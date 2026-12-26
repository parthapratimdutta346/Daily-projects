# LSM-Tree & WAL Key-Value Storage Engine (Python)

Zero-dependency Python 3 implementation of a crash-recoverable **Write-Ahead Log (WAL)** and **Log-Structured Merge-Tree (LSM-Tree)** key-value storage engine.

## Features

- **CRC32-Checksummed WAL (`wal.log`)**: Every `put` and tombstone `delete` is framed with a length prefix and CRC32 checksum, `fsync`ed, and automatically recovered on startup—including safe truncation of torn or corrupted tail frames.
- **Sorted MemTable & Immutable Binary SSTables (`seg_*.sst`)**: Automatically flushes full MemTables to sorted on-disk SSTable segments with a 32-byte magic footer, sparse byte-offset index for bounded `seek()` reads, and deterministic SHA-256 double-hashed Bloom filters.
- **Tombstone Deletes & Range Scans**: Reads merge MemTable and SSTables newest-to-oldest (`get` and `scan [start..end]`) so overwrites and deletes shadow older segments cleanly.
- **Compaction & Telemetry**: Merges fragmented SSTables, deduplicates stale versions, reclaims tombstones on base compaction, and tracks `bloom_skips`, `bounds_skips`, and disk scans.

## Project Structure

- `lsm_kv.py` — WAL, Bloom filter, binary SSTable reader/writer, LSM engine, and CLI
- `sample_ops.json` — Sample operational workload for replay
- `test_lsm_kv.py` — `unittest` suite covering WAL recovery, torn-tail truncation, Bloom filters, tombstones, compaction, and CLI execution

## Usage

Run commands inside `2026-12-25-lsm-kv-engine`:

```bash
# Run self-contained demo (writes, crash recovery, Bloom skips, range scan, compaction)
python lsm_kv.py demo

# Replay the sample workload into a fresh temporary database directory
python lsm_kv.py replay sample_ops.json --db ./tmp_db --fresh --json

# Direct CLI operations
python lsm_kv.py put --db ./tmp_db session:42 active
python lsm_kv.py get --db ./tmp_db session:42
python lsm_kv.py scan --db ./tmp_db --start session:00 --end session:99
python lsm_kv.py compact --db ./tmp_db
python lsm_kv.py stats --db ./tmp_db
```

## Run Tests

```bash
python -m unittest test_lsm_kv.py -v
```
