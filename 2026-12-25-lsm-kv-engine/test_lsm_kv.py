#!/usr/bin/env python3
"""Unit and CLI verification tests for lsm_kv.py."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from lsm_kv import BloomFilter, LsmKvEngine, replay_workload


class TestBloomFilter(unittest.TestCase):
    def test_zero_false_negatives_and_low_false_positives(self):
        bf = BloomFilter.for_capacity(200, false_positive_rate=0.01)
        inserted = [f"key:{i}" for i in range(200)]
        for k in inserted:
            bf.add(k)

        for k in inserted:
            self.assertTrue(bf.might_contain(k), f"False negative for {k}")

        false_positives = sum(1 for i in range(200, 1200) if bf.might_contain(f"key:{i}"))
        self.assertLess(false_positives, 40)


class TestLsmKvEngine(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_dir = Path(self.tmp.name) / "db"

    def tearDown(self):
        self.tmp.cleanup()

    def test_wal_crash_recovery_rebuilds_unflushed_memtable(self):
        engine = LsmKvEngine(self.db_dir, memtable_max_entries=10)
        engine.put("alpha", "1")
        engine.put("beta", "2")
        engine.delete("alpha")
        # Simulate crash without calling flush()
        del engine

        recovered = LsmKvEngine(self.db_dir, memtable_max_entries=10)
        self.assertEqual(recovered.last_recovery.records_replayed, 3)
        self.assertFalse(recovered.last_recovery.corrupted_tail)
        self.assertIsNone(recovered.get("alpha"))
        self.assertEqual(recovered.get("beta"), "2")

    def test_wal_torn_tail_and_corrupted_crc_recovery(self):
        engine = LsmKvEngine(self.db_dir, memtable_max_entries=10)
        engine.put("good1", "ok")
        engine.put("good2", "still-ok")
        wal_path = self.db_dir / "wal.log"
        valid_size = wal_path.stat().st_size

        # Append half-written / corrupted bytes simulating power loss mid-fsync
        with open(wal_path, "ab") as f:
            f.write(b"\x00\x00\x00\x20BADCRC!!")

        recovered = LsmKvEngine(self.db_dir, memtable_max_entries=10)
        self.assertTrue(recovered.last_recovery.corrupted_tail)
        self.assertEqual(recovered.last_recovery.truncated_bytes, 12)
        self.assertEqual(wal_path.stat().st_size, valid_size)
        self.assertEqual(recovered.get("good1"), "ok")
        self.assertEqual(recovered.get("good2"), "still-ok")

    def test_flush_tombstone_shadowing_and_compaction(self):
        engine = LsmKvEngine(self.db_dir, memtable_max_entries=3, index_stride=2)
        engine.put("k1", "v1")
        engine.put("k2", "v1")
        engine.put("k3", "v1")  # auto-flush #1

        engine.put("k2", "v2")
        engine.delete("k1")
        engine.put("k4", "v1")  # auto-flush #2

        self.assertEqual(len(engine.sstables), 2)
        self.assertIsNone(engine.get("k1"))
        self.assertEqual(engine.get("k2"), "v2")
        self.assertEqual(engine.get("k3"), "v1")
        self.assertEqual(engine.get("k4"), "v1")

        # Reopen from manifest + SSTables
        reopened = LsmKvEngine(self.db_dir, memtable_max_entries=3, index_stride=2)
        self.assertEqual(reopened.scan("k1", "k4"), [("k2", "v2"), ("k3", "v1"), ("k4", "v1")])

        comp = reopened.compact()
        self.assertEqual(comp.input_sstables, 2)
        self.assertEqual(comp.output_sstables, 1)
        self.assertEqual(comp.entries_before, 6)
        self.assertEqual(comp.entries_after, 3)
        self.assertEqual(comp.tombstones_dropped, 1)
        self.assertEqual(reopened.scan("k1", "k4"), [("k2", "v2"), ("k3", "v1"), ("k4", "v1")])

    def test_bloom_and_bounds_skip_telemetry(self):
        engine = LsmKvEngine(self.db_dir, memtable_max_entries=4, index_stride=2)
        for i in range(10, 22):
            engine.put(f"item:{i}", str(i))
        engine.flush()

        # Out-of-bounds key should skip via min/max bounds
        self.assertIsNone(engine.get("item:01"))
        self.assertGreaterEqual(engine.bounds_skips, 1)

        # In-bounds missing key should almost always skip via Bloom filter
        scans_before = engine.sstable_disk_scans
        for j in range(100, 130):
            self.assertIsNone(engine.get(f"item:15_missing_{j}"))
        self.assertGreater(engine.bloom_skips, 20)
        self.assertLess(engine.sstable_disk_scans - scans_before, 5)

    def test_sample_workload_replay_and_cli_demo(self):
        project_dir = Path(__file__).resolve().parent
        ops = json.loads((project_dir / "sample_ops.json").read_text(encoding="utf-8"))
        out = replay_workload(self.db_dir, ops, memtable_max=3)
        self.assertEqual(out["stats"]["sstable_count"], 1)
        final_scan = out["results"][-1]["items"]
        self.assertEqual(final_scan, [("user:102", "grace-hopper"), ("user:103", "linus")])

        proc = subprocess.run(
            [sys.executable, str(project_dir / "lsm_kv.py"), "demo", "--json"],
            capture_output=True,
            text=True,
            check=True,
        )
        demo_data = json.loads(proc.stdout)
        self.assertEqual(demo_data["wal_records_replayed"], 3)
        self.assertEqual(demo_data["lookups"]["user:002"], "v2-upgraded")
        self.assertIsNone(demo_data["lookups"]["user:003"])
        self.assertEqual(demo_data["lookups"]["user:011"], "unflushed-in-wal")


if __name__ == "__main__":
    unittest.main()
