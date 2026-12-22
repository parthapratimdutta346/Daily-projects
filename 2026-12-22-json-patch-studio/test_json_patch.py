"""Unit tests for json_patch (RFC 6901 & RFC 6902)."""

import unittest

from json_patch import (
    PatchError,
    apply_patch,
    diff_json,
    parse_pointer,
    resolve_pointer,
    reverse_patch,
)


class TestJsonPatch(unittest.TestCase):
    def test_pointer_escaping_and_resolution(self):
        doc = {"a/b": {"m~n": [10, 20, 30]}}
        self.assertEqual(parse_pointer("/a~1b/m~0n/1"), ["a/b", "m~n", "1"])
        self.assertEqual(resolve_pointer(doc, "/a~1b/m~0n/1"), 20)
        with self.assertRaises(PatchError):
            resolve_pointer(doc, "a/b")

    def test_apply_all_rfc6902_ops(self):
        doc = {"a": 1, "b": [10, 20], "c": {"x": 5}}
        patch = [
            {"op": "test", "path": "/a", "value": 1},
            {"op": "add", "path": "/b/-", "value": 30},
            {"op": "replace", "path": "/a", "value": 2},
            {"op": "copy", "path": "/d", "from": "/c"},
            {"op": "move", "path": "/e", "from": "/c/x"},
            {"op": "remove", "path": "/c"},
        ]
        result = apply_patch(doc, patch)
        self.assertEqual(result, {"a": 2, "b": [10, 20, 30], "d": {"x": 5}, "e": 5})
        # Original document remains untouched
        self.assertEqual(doc["a"], 1)
        self.assertEqual(doc["b"], [10, 20])

    def test_test_op_failure_is_atomic(self):
        doc = {"status": "ok", "count": 1}
        patch = [
            {"op": "replace", "path": "/count", "value": 99},
            {"op": "test", "path": "/status", "value": "failed"},
        ]
        with self.assertRaises(PatchError):
            apply_patch(doc, patch)
        self.assertEqual(doc["count"], 1)

    def test_diff_and_reverse_roundtrip(self):
        before = {
            "service": "api",
            "replicas": 2,
            "routes": ["/health", "/v1"],
            "old": True,
        }
        after = {
            "service": "api",
            "replicas": 5,
            "routes": ["/health", "/v1", "/v2"],
            "owner": "core",
        }
        forward = diff_json(before, after)
        self.assertEqual(apply_patch(before, forward), after)

        backward = reverse_patch(before, after)
        self.assertEqual(apply_patch(after, backward), before)

    def test_ignore_paths(self):
        before = {"version": "1.0", "updated_at": "2026-12-21"}
        after = {"version": "1.1", "updated_at": "2026-12-22"}
        patch = diff_json(before, after, ignore_paths={"/updated_at"})
        self.assertEqual(patch, [{"op": "replace", "path": "/version", "value": "1.1"}])

    def test_bool_and_int_not_treated_as_equal(self):
        with self.assertRaises(PatchError):
            apply_patch({"flag": True}, [{"op": "test", "path": "/flag", "value": 1}])


if __name__ == "__main__":
    unittest.main()
