#!/usr/bin/env python3
"""Zero-dependency Write-Ahead Log (WAL) & LSM-Tree Key-Value Storage Engine.

Implements:
- CRC32-checksummed binary Write-Ahead Log with torn-tail crash recovery
- Sorted in-memory MemTable with tombstone deletes and configurable flush threshold
- Immutable binary SSTables with sparse byte-offset index and deterministic Bloom filter
- Multi-source point lookup and range scan (MemTable -> newest SSTable -> oldest SSTable)
- Full/base compaction that deduplicates overwritten keys and reclaims tombstones
"""

from __future__ import annotations

import argparse
import bisect
import hashlib
import json
import math
import os
import shutil
import struct
import sys
import tempfile
import zlib
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Dict, Iterator, List, Optional, Tuple

OP_PUT = 1
OP_DELETE = 2

# WAL frame: payload_len (I), crc32 (I) + payload: op (B), seq (Q), klen (I), vlen (I)
WAL_PREFIX_FMT = ">II"
WAL_PREFIX_SIZE = struct.calcsize(WAL_PREFIX_FMT)
WAL_BODY_HDR_FMT = ">BQII"
WAL_BODY_HDR_SIZE = struct.calcsize(WAL_BODY_HDR_FMT)

# SSTable data record: op (B), seq (Q), klen (I), vlen (I)
SST_REC_HDR_FMT = ">BQII"
SST_REC_HDR_SIZE = struct.calcsize(SST_REC_HDR_FMT)

# SSTable 32-byte footer: index_offset (Q), bloom_offset (Q), meta_offset (Q), magic (8s)
SST_FOOTER_FMT = ">QQQ8s"
SST_FOOTER_SIZE = struct.calcsize(SST_FOOTER_FMT)
SST_MAGIC = b"LSMSST01"


@dataclass(frozen=True)
class Entry:
    key: str
    value: Optional[str]
    tombstone: bool
    seq: int


@dataclass
class RecoveryReport:
    records_replayed: int = 0
    truncated_bytes: int = 0
    last_seq: int = 0
    corrupted_tail: bool = False


@dataclass
class CompactionReport:
    input_sstables: int
    output_sstables: int
    entries_before: int
    entries_after: int
    tombstones_dropped: int
    bytes_before: int
    bytes_after: int


@dataclass
class EngineStats:
    memtable_entries: int
    memtable_tombstones: int
    sstable_count: int
    total_sstable_entries: int
    total_sstable_bytes: int
    wal_bytes: int
    next_seq: int
    gets: int
    bloom_skips: int
    bounds_skips: int
    sstable_disk_scans: int
    compactions: int
    flushes: int


class BloomFilter:
    """Deterministic Bloom filter backed by SHA-256 double hashing."""

    def __init__(self, num_bits: int, num_hashes: int, bits: Optional[bytes] = None) -> None:
        self.num_bits = max(64, num_bits)
        self.num_hashes = max(1, num_hashes)
        byte_len = (self.num_bits + 7) // 8
        if bits is not None:
            if len(bits) != byte_len:
                raise ValueError(f"Expected {byte_len} bloom bytes, got {len(bits)}")
            self.bits = bytearray(bits)
        else:
            self.bits = bytearray(byte_len)

    @classmethod
    def for_capacity(cls, expected_items: int, false_positive_rate: float = 0.01) -> "BloomFilter":
        n = max(1, expected_items)
        p = min(0.5, max(1e-6, false_positive_rate))
        m = max(64, int(math.ceil(-(n * math.log(p)) / (math.log(2) ** 2))))
        k = max(1, min(12, round((m / n) * math.log(2))))
        return cls(num_bits=m, num_hashes=k)

    def _positions(self, key: str) -> Iterator[int]:
        digest = hashlib.sha256(key.encode("utf-8")).digest()
        h1 = int.from_bytes(digest[:8], "big")
        h2 = int.from_bytes(digest[8:16], "big") or 0x9E3779B97F4A7C15
        for i in range(self.num_hashes):
            yield (h1 + i * h2) % self.num_bits

    def add(self, key: str) -> None:
        for pos in self._positions(key):
            self.bits[pos >> 3] |= 1 << (pos & 7)

    def might_contain(self, key: str) -> bool:
        for pos in self._positions(key):
            if not (self.bits[pos >> 3] & (1 << (pos & 7))):
                return False
        return True


class WriteAheadLog:
    """Append-only CRC32-checksummed binary WAL with crash-safe tail truncation."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            self.path.write_bytes(b"")

    def append(self, op: int, seq: int, key: str, value: Optional[str]) -> None:
        key_b = key.encode("utf-8")
        val_b = b"" if value is None else value.encode("utf-8")
        body = struct.pack(WAL_BODY_HDR_FMT, op, seq, len(key_b), len(val_b)) + key_b + val_b
        crc = zlib.crc32(body) & 0xFFFFFFFF
        frame = struct.pack(WAL_PREFIX_FMT, len(body), crc) + body
        with open(self.path, "ab") as f:
            f.write(frame)
            f.flush()
            os.fsync(f.fileno())

    def recover(self) -> Tuple[List[Entry], RecoveryReport]:
        data = self.path.read_bytes()
        offset = 0
        total = len(data)
        entries: List[Entry] = []
        report = RecoveryReport()

        while offset < total:
            if offset + WAL_PREFIX_SIZE > total:
                report.corrupted_tail = True
                break
            body_len, expected_crc = struct.unpack_from(WAL_PREFIX_FMT, data, offset)
            body_start = offset + WAL_PREFIX_SIZE
            body_end = body_start + body_len
            if body_len < WAL_BODY_HDR_SIZE or body_end > total:
                report.corrupted_tail = True
                break
            body = data[body_start:body_end]
            actual_crc = zlib.crc32(body) & 0xFFFFFFFF
            if actual_crc != expected_crc:
                report.corrupted_tail = True
                break

            op, seq, klen, vlen = struct.unpack_from(WAL_BODY_HDR_FMT, body, 0)
            if WAL_BODY_HDR_SIZE + klen + vlen != body_len or op not in (OP_PUT, OP_DELETE):
                report.corrupted_tail = True
                break

            key_start = WAL_BODY_HDR_SIZE
            val_start = key_start + klen
            key = body[key_start:val_start].decode("utf-8")
            val = None if op == OP_DELETE else body[val_start : val_start + vlen].decode("utf-8")
            entries.append(Entry(key=key, value=val, tombstone=(op == OP_DELETE), seq=seq))
            report.records_replayed += 1
            report.last_seq = max(report.last_seq, seq)
            offset = body_end

        if report.corrupted_tail and offset < total:
            report.truncated_bytes = total - offset
            with open(self.path, "r+b") as f:
                f.truncate(offset)
                f.flush()
                os.fsync(f.fileno())

        return entries, report

    def reset(self) -> None:
        tmp = self.path.with_suffix(".wal.tmp")
        with open(tmp, "wb") as f:
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)

    def size_bytes(self) -> int:
        return self.path.stat().st_size if self.path.exists() else 0


@dataclass
class SSTableMeta:
    sstable_id: int
    filename: str
    level: int
    min_key: str
    max_key: str
    entry_count: int
    tombstone_count: int
    bloom_bits: int
    bloom_hashes: int
    index_stride: int
    file_size: int = 0


class SSTable:
    """Immutable on-disk sorted string table with sparse index and Bloom filter."""

    def __init__(
        self,
        path: Path,
        meta: SSTableMeta,
        sparse_index: List[Tuple[str, int]],
        bloom: BloomFilter,
        index_offset: int,
    ) -> None:
        self.path = path
        self.meta = meta
        self.sparse_index = sparse_index
        self.index_keys = [item[0] for item in sparse_index]
        self.bloom = bloom
        self.index_offset = index_offset

    @classmethod
    def write(
        cls,
        path: Path,
        sstable_id: int,
        entries: List[Entry],
        level: int = 0,
        index_stride: int = 4,
    ) -> "SSTable":
        if not entries:
            raise ValueError("Cannot write an empty SSTable")
        sorted_entries = sorted(entries, key=lambda e: e.key)
        bloom = BloomFilter.for_capacity(len(sorted_entries), false_positive_rate=0.01)
        sparse_index: List[Tuple[str, int]] = []
        tombstones = 0

        tmp_path = path.with_suffix(".sst.tmp")
        with open(tmp_path, "wb") as f:
            for idx, entry in enumerate(sorted_entries):
                offset = f.tell()
                if idx % max(1, index_stride) == 0:
                    sparse_index.append((entry.key, offset))
                bloom.add(entry.key)
                if entry.tombstone:
                    tombstones += 1
                key_b = entry.key.encode("utf-8")
                val_b = b"" if entry.value is None else entry.value.encode("utf-8")
                op = OP_DELETE if entry.tombstone else OP_PUT
                f.write(struct.pack(SST_REC_HDR_FMT, op, entry.seq, len(key_b), len(val_b)))
                f.write(key_b)
                f.write(val_b)

            index_offset = f.tell()
            index_bytes = json.dumps(sparse_index, separators=(",", ":")).encode("utf-8")
            f.write(index_bytes)

            bloom_offset = f.tell()
            f.write(bloom.bits)

            meta_offset = f.tell()
            meta_dict = {
                "sstable_id": sstable_id,
                "filename": path.name,
                "level": level,
                "min_key": sorted_entries[0].key,
                "max_key": sorted_entries[-1].key,
                "entry_count": len(sorted_entries),
                "tombstone_count": tombstones,
                "bloom_bits": bloom.num_bits,
                "bloom_hashes": bloom.num_hashes,
                "index_stride": max(1, index_stride),
            }
            f.write(json.dumps(meta_dict, separators=(",", ":")).encode("utf-8"))
            f.write(struct.pack(SST_FOOTER_FMT, index_offset, bloom_offset, meta_offset, SST_MAGIC))
            f.flush()
            os.fsync(f.fileno())

        os.replace(tmp_path, path)
        file_size = path.stat().st_size
        meta = SSTableMeta(file_size=file_size, **meta_dict)
        return cls(path=path, meta=meta, sparse_index=sparse_index, bloom=bloom, index_offset=index_offset)

    @classmethod
    def open(cls, path: Path) -> "SSTable":
        file_size = path.stat().st_size
        if file_size < SST_FOOTER_SIZE:
            raise ValueError(f"Corrupted SSTable {path}: smaller than footer")
        with open(path, "rb") as f:
            f.seek(file_size - SST_FOOTER_SIZE)
            index_offset, bloom_offset, meta_offset, magic = struct.unpack(
                SST_FOOTER_FMT, f.read(SST_FOOTER_SIZE)
            )
            if magic != SST_MAGIC:
                raise ValueError(f"Invalid SSTable magic in {path}")

            f.seek(index_offset)
            sparse_raw = json.loads(f.read(bloom_offset - index_offset).decode("utf-8"))
            sparse_index = [(str(k), int(off)) for k, off in sparse_raw]

            f.seek(bloom_offset)
            bloom_bytes = f.read(meta_offset - bloom_offset)

            f.seek(meta_offset)
            meta_dict = json.loads(f.read((file_size - SST_FOOTER_SIZE) - meta_offset).decode("utf-8"))

        bloom = BloomFilter(
            num_bits=meta_dict["bloom_bits"],
            num_hashes=meta_dict["bloom_hashes"],
            bits=bloom_bytes,
        )
        meta = SSTableMeta(file_size=file_size, **meta_dict)
        return cls(path=path, meta=meta, sparse_index=sparse_index, bloom=bloom, index_offset=index_offset)

    def _read_entry_at(self, f) -> Entry:
        hdr = f.read(SST_REC_HDR_SIZE)
        op, seq, klen, vlen = struct.unpack(SST_REC_HDR_FMT, hdr)
        key = f.read(klen).decode("utf-8")
        val_raw = f.read(vlen)
        tombstone = op == OP_DELETE
        val = None if tombstone else val_raw.decode("utf-8")
        return Entry(key=key, value=val, tombstone=tombstone, seq=seq)

    def get(self, key: str) -> Tuple[Optional[Entry], str]:
        """Returns (Entry | None, outcome_tag) where outcome_tag in {'bounds_skip','bloom_skip','hit','miss'}."""
        if key < self.meta.min_key or key > self.meta.max_key:
            return None, "bounds_skip"
        if not self.bloom.might_contain(key):
            return None, "bloom_skip"

        block_idx = bisect.bisect_right(self.index_keys, key) - 1
        if block_idx < 0:
            return None, "miss"
        start_offset = self.sparse_index[block_idx][1]
        end_offset = (
            self.sparse_index[block_idx + 1][1]
            if block_idx + 1 < len(self.sparse_index)
            else self.index_offset
        )

        with open(self.path, "rb") as f:
            f.seek(start_offset)
            while f.tell() < end_offset:
                entry = self._read_entry_at(f)
                if entry.key == key:
                    return entry, "hit"
                if entry.key > key:
                    break
        return None, "miss"

    def scan_range(self, start_key: Optional[str], end_key: Optional[str]) -> Iterator[Entry]:
        if start_key is not None and start_key > self.meta.max_key:
            return
        if end_key is not None and end_key < self.meta.min_key:
            return

        if start_key is None:
            start_offset = 0
        else:
            block_idx = max(0, bisect.bisect_right(self.index_keys, start_key) - 1)
            start_offset = self.sparse_index[block_idx][1]

        with open(self.path, "rb") as f:
            f.seek(start_offset)
            while f.tell() < self.index_offset:
                entry = self._read_entry_at(f)
                if start_key is not None and entry.key < start_key:
                    continue
                if end_key is not None and entry.key > end_key:
                    break
                yield entry

    def iter_all(self) -> Iterator[Entry]:
        yield from self.scan_range(None, None)


class LsmKvEngine:
    """Crash-recoverable LSM-Tree Key-Value Store."""

    def __init__(
        self,
        db_dir: str | Path,
        memtable_max_entries: int = 8,
        index_stride: int = 4,
    ) -> None:
        self.db_dir = Path(db_dir)
        self.db_dir.mkdir(parents=True, exist_ok=True)
        self.memtable_max_entries = max(1, memtable_max_entries)
        self.index_stride = max(1, index_stride)

        self.manifest_path = self.db_dir / "manifest.json"
        self.wal = WriteAheadLog(self.db_dir / "wal.log")

        self.memtable: Dict[str, Entry] = {}
        self.sstables: List[SSTable] = []  # ordered oldest -> newest
        self.next_seq: int = 1
        self.next_sstable_id: int = 1

        # Telemetry counters
        self.gets = 0
        self.bloom_skips = 0
        self.bounds_skips = 0
        self.sstable_disk_scans = 0
        self.compactions = 0
        self.flushes = 0

        self._load_manifest()
        self.last_recovery = self._recover_wal()

    def _load_manifest(self) -> None:
        if not self.manifest_path.exists():
            self._save_manifest()
            return
        data = json.loads(self.manifest_path.read_text(encoding="utf-8"))
        self.next_sstable_id = int(data.get("next_sstable_id", 1))
        self.next_seq = int(data.get("next_seq", 1))
        self.sstables = []
        for fname in data.get("sstables", []):
            sst_path = self.db_dir / fname
            if sst_path.exists():
                self.sstables.append(SSTable.open(sst_path))

    def _save_manifest(self) -> None:
        payload = {
            "next_sstable_id": self.next_sstable_id,
            "next_seq": self.next_seq,
            "sstables": [sst.meta.filename for sst in self.sstables],
        }
        tmp = self.manifest_path.with_suffix(".json.tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.manifest_path)

    def _recover_wal(self) -> RecoveryReport:
        entries, report = self.wal.recover()
        for entry in entries:
            self.memtable[entry.key] = entry
            self.next_seq = max(self.next_seq, entry.seq + 1)
        return report

    def put(self, key: str, value: str) -> int:
        if not key:
            raise ValueError("Key must be non-empty")
        seq = self.next_seq
        self.next_seq += 1
        self.wal.append(OP_PUT, seq, key, value)
        self.memtable[key] = Entry(key=key, value=value, tombstone=False, seq=seq)
        if len(self.memtable) >= self.memtable_max_entries:
            self.flush()
        return seq

    def delete(self, key: str) -> int:
        if not key:
            raise ValueError("Key must be non-empty")
        seq = self.next_seq
        self.next_seq += 1
        self.wal.append(OP_DELETE, seq, key, None)
        self.memtable[key] = Entry(key=key, value=None, tombstone=True, seq=seq)
        if len(self.memtable) >= self.memtable_max_entries:
            self.flush()
        return seq

    def flush(self) -> Optional[SSTableMeta]:
        if not self.memtable:
            return None
        sst_id = self.next_sstable_id
        self.next_sstable_id += 1
        filename = f"seg_{sst_id:06d}.sst"
        sst = SSTable.write(
            path=self.db_dir / filename,
            sstable_id=sst_id,
            entries=list(self.memtable.values()),
            level=0,
            index_stride=self.index_stride,
        )
        self.sstables.append(sst)
        self._save_manifest()
        self.memtable.clear()
        self.wal.reset()
        self.flushes += 1
        return sst.meta

    def get(self, key: str) -> Optional[str]:
        self.gets += 1
        if key in self.memtable:
            entry = self.memtable[key]
            return None if entry.tombstone else entry.value

        # Search SSTables from newest to oldest
        for sst in reversed(self.sstables):
            entry, tag = sst.get(key)
            if tag == "bounds_skip":
                self.bounds_skips += 1
                continue
            if tag == "bloom_skip":
                self.bloom_skips += 1
                continue
            self.sstable_disk_scans += 1
            if entry is not None:
                return None if entry.tombstone else entry.value
        return None

    def scan(
        self, start_key: Optional[str] = None, end_key: Optional[str] = None
    ) -> List[Tuple[str, str]]:
        merged: Dict[str, Entry] = {}
        # Oldest to newest SSTables, then MemTable overrides everything
        for sst in self.sstables:
            for entry in sst.scan_range(start_key, end_key):
                prev = merged.get(entry.key)
                if prev is None or entry.seq >= prev.seq:
                    merged[entry.key] = entry
        for key, entry in self.memtable.items():
            if start_key is not None and key < start_key:
                continue
            if end_key is not None and key > end_key:
                continue
            prev = merged.get(key)
            if prev is None or entry.seq >= prev.seq:
                merged[key] = entry

        return [
            (k, e.value)
            for k, e in sorted(merged.items(), key=lambda kv: kv[0])
            if not e.tombstone and e.value is not None
        ]

    def compact(self) -> CompactionReport:
        if not self.sstables:
            return CompactionReport(0, 0, 0, 0, 0, 0, 0)

        entries_before = sum(s.meta.entry_count for s in self.sstables)
        bytes_before = sum(s.meta.file_size for s in self.sstables)
        input_count = len(self.sstables)

        merged: Dict[str, Entry] = {}
        for sst in self.sstables:
            for entry in sst.iter_all():
                prev = merged.get(entry.key)
                if prev is None or entry.seq >= prev.seq:
                    merged[entry.key] = entry

        # Full compaction across all SSTables can safely drop all tombstones
        tombstones_dropped = sum(1 for e in merged.values() if e.tombstone)
        live_entries = [e for e in merged.values() if not e.tombstone]
        live_entries.sort(key=lambda e: e.key)

        old_sstables = list(self.sstables)
        new_sstables: List[SSTable] = []
        if live_entries:
            sst_id = self.next_sstable_id
            self.next_sstable_id += 1
            filename = f"seg_{sst_id:06d}.sst"
            new_sst = SSTable.write(
                path=self.db_dir / filename,
                sstable_id=sst_id,
                entries=live_entries,
                level=1,
                index_stride=self.index_stride,
            )
            new_sstables.append(new_sst)

        self.sstables = new_sstables
        self._save_manifest()
        for old in old_sstables:
            if old.path.exists():
                old.path.unlink()

        self.compactions += 1
        bytes_after = sum(s.meta.file_size for s in new_sstables)
        return CompactionReport(
            input_sstables=input_count,
            output_sstables=len(new_sstables),
            entries_before=entries_before,
            entries_after=len(live_entries),
            tombstones_dropped=tombstones_dropped,
            bytes_before=bytes_before,
            bytes_after=bytes_after,
        )

    def stats(self) -> EngineStats:
        return EngineStats(
            memtable_entries=len(self.memtable),
            memtable_tombstones=sum(1 for e in self.memtable.values() if e.tombstone),
            sstable_count=len(self.sstables),
            total_sstable_entries=sum(s.meta.entry_count for s in self.sstables),
            total_sstable_bytes=sum(s.meta.file_size for s in self.sstables),
            wal_bytes=self.wal.size_bytes(),
            next_seq=self.next_seq,
            gets=self.gets,
            bloom_skips=self.bloom_skips,
            bounds_skips=self.bounds_skips,
            sstable_disk_scans=self.sstable_disk_scans,
            compactions=self.compactions,
            flushes=self.flushes,
        )


def replay_workload(db_dir: Path, ops: List[dict], memtable_max: int = 8) -> dict:
    engine = LsmKvEngine(db_dir, memtable_max_entries=memtable_max)
    results = []
    for step in ops:
        action = step["op"].lower()
        if action == "put":
            seq = engine.put(step["key"], str(step["value"]))
            results.append({"op": "put", "key": step["key"], "seq": seq})
        elif action == "delete":
            seq = engine.delete(step["key"])
            results.append({"op": "delete", "key": step["key"], "seq": seq})
        elif action == "get":
            val = engine.get(step["key"])
            results.append({"op": "get", "key": step["key"], "value": val})
        elif action == "scan":
            items = engine.scan(step.get("start"), step.get("end"))
            results.append({"op": "scan", "count": len(items), "items": items})
        elif action == "flush":
            meta = engine.flush()
            results.append({"op": "flush", "sstable": meta.filename if meta else None})
        elif action == "compact":
            rep = engine.compact()
            results.append({"op": "compact", "report": asdict(rep)})
        else:
            raise ValueError(f"Unsupported workload op: {action}")

    return {
        "results": results,
        "stats": asdict(engine.stats()),
        "sstables": [asdict(s.meta) for s in engine.sstables],
    }


def run_demo() -> dict:
    with tempfile.TemporaryDirectory(prefix="lsm_demo_") as tmp:
        db_dir = Path(tmp) / "db"
        engine = LsmKvEngine(db_dir, memtable_max_entries=4, index_stride=2)

        # Phase 1: Write batch across multiple SSTable flushes
        for i in range(1, 11):
            engine.put(f"user:{i:03d}", f"v1-account-{i}")

        # Phase 2: Overwrites & tombstones -> triggers another flush + MemTable residency
        engine.put("user:002", "v2-upgraded")
        engine.put("user:005", "v2-upgraded")
        engine.delete("user:003")
        engine.delete("user:007")
        engine.put("user:011", "unflushed-in-wal")

        # Phase 3: Simulate crash by reopening engine from disk (recovers user:011 from WAL)
        recovered_engine = LsmKvEngine(db_dir, memtable_max_entries=4, index_stride=2)
        wal_recovered = recovered_engine.last_recovery.records_replayed

        # Probe existing, deleted, and missing keys to exercise Bloom filter
        lookups = {
            "user:002": recovered_engine.get("user:002"),
            "user:003": recovered_engine.get("user:003"),
            "user:011": recovered_engine.get("user:011"),
            "user:999": recovered_engine.get("user:999"),
            "user:004_missing_probe": recovered_engine.get("user:004_missing"),
        }
        range_items = recovered_engine.scan("user:001", "user:006")
        compaction = recovered_engine.compact()
        final_stats = recovered_engine.stats()

        return {
            "wal_records_replayed": wal_recovered,
            "lookups": lookups,
            "scan_user_001_to_006": range_items,
            "compaction": asdict(compaction),
            "stats": asdict(final_stats),
        }


def format_demo_report(summary: dict) -> str:
    comp = summary["compaction"]
    st = summary["stats"]
    lines = [
        "=== LSM-Tree & WAL Key-Value Engine Demo ===",
        f"Crash Recovery: replayed {summary['wal_records_replayed']} WAL record(s) into MemTable",
        "",
        "Lookups:",
    ]
    for k, v in summary["lookups"].items():
        lines.append(f"  get({k!r}) -> {v!r}")
    lines.append("")
    lines.append(f"Range Scan [user:001 .. user:006]: {len(summary['scan_user_001_to_006'])} live key(s)")
    for k, v in summary["scan_user_001_to_006"]:
        lines.append(f"  {k} = {v}")
    lines.extend(
        [
            "",
            "Compaction Report:",
            f"  SSTables: {comp['input_sstables']} -> {comp['output_sstables']}",
            f"  Entries:  {comp['entries_before']} -> {comp['entries_after']} "
            f"(tombstones dropped: {comp['tombstones_dropped']})",
            f"  Disk:     {comp['bytes_before']} B -> {comp['bytes_after']} B",
            "",
            "Engine Telemetry:",
            f"  Gets: {st['gets']} | Bloom skips: {st['bloom_skips']} | "
            f"Bounds skips: {st['bounds_skips']} | Disk scans: {st['sstable_disk_scans']}",
            f"  MemTable entries: {st['memtable_entries']} | Active SSTables: {st['sstable_count']} | "
            f"WAL bytes: {st['wal_bytes']}",
        ]
    )
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="WAL + LSM-Tree Key-Value Storage Engine CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_demo = sub.add_parser("demo", help="Run self-contained crash-recovery, Bloom & compaction demo")
    p_demo.add_argument("--json", action="store_true", help="Emit JSON output")

    p_replay = sub.add_parser("replay", help="Replay a JSON workload file")
    p_replay.add_argument("workload", help="Path to workload JSON file")
    p_replay.add_argument("--db", default="./lsm_data", help="Database directory")
    p_replay.add_argument("--memtable-max", type=int, default=4, help="MemTable flush threshold")
    p_replay.add_argument("--fresh", action="store_true", help="Clear database directory before replay")
    p_replay.add_argument("--json", action="store_true", help="Emit JSON output")

    for name in ("put", "get", "delete", "scan", "flush", "compact", "stats"):
        sp = sub.add_parser(name, help=f"Execute {name} operation")
        sp.add_argument("--db", default="./lsm_data", help="Database directory")
        sp.add_argument("--memtable-max", type=int, default=8, help="MemTable flush threshold")
        if name in ("put", "get", "delete"):
            sp.add_argument("key")
        if name == "put":
            sp.add_argument("value")
        if name == "scan":
            sp.add_argument("--start", default=None)
            sp.add_argument("--end", default=None)

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "demo":
        summary = run_demo()
        if args.json:
            print(json.dumps(summary, indent=2))
        else:
            print(format_demo_report(summary))
        return 0

    if args.command == "replay":
        db_dir = Path(args.db)
        if args.fresh and db_dir.exists():
            shutil.rmtree(db_dir)
        ops = json.loads(Path(args.workload).read_text(encoding="utf-8"))
        out = replay_workload(db_dir, ops, memtable_max=args.memtable_max)
        if args.json:
            print(json.dumps(out, indent=2))
        else:
            print(f"Replayed {len(out['results'])} operations against {db_dir}")
            print(json.dumps(out["stats"], indent=2))
        return 0

    engine = LsmKvEngine(args.db, memtable_max_entries=args.memtable_max)
    if args.command == "put":
        seq = engine.put(args.key, args.value)
        print(json.dumps({"ok": True, "seq": seq}))
    elif args.command == "delete":
        seq = engine.delete(args.key)
        print(json.dumps({"ok": True, "seq": seq}))
    elif args.command == "get":
        val = engine.get(args.key)
        print(json.dumps({"key": args.key, "found": val is not None, "value": val}))
    elif args.command == "scan":
        print(json.dumps({"items": engine.scan(args.start, args.end)}))
    elif args.command == "flush":
        meta = engine.flush()
        print(json.dumps({"flushed": asdict(meta) if meta else None}))
    elif args.command == "compact":
        print(json.dumps(asdict(engine.compact()), indent=2))
    elif args.command == "stats":
        print(json.dumps(asdict(engine.stats()), indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
