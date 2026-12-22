"""Zero-dependency RFC 6901 (JSON Pointer) and RFC 6902 (JSON Patch) engine & CLI."""

from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path
from typing import Any


class PatchError(ValueError):
    """Raised when a JSON Pointer lookup or RFC 6902 patch operation fails."""


def unescape_token(token: str) -> str:
    return token.replace("~1", "/").replace("~0", "~")


def escape_token(token: str) -> str:
    return token.replace("~", "~0").replace("/", "~1")


def parse_pointer(pointer: str) -> list[str]:
    if pointer == "":
        return []
    if not pointer.startswith("/"):
        raise PatchError(f"Invalid JSON Pointer (must start with '/'): {pointer!r}")
    return [unescape_token(part) for part in pointer[1:].split("/")]


def format_pointer(tokens: list[str]) -> str:
    if not tokens:
        return ""
    return "/" + "/".join(escape_token(str(t)) for t in tokens)


def _parse_array_index(token: str, length: int, allow_end: bool = False) -> int:
    if token == "-" and allow_end:
        return length
    if not token.isdigit() or (len(token) > 1 and token.startswith("0")):
        raise PatchError(f"Invalid array index token: {token!r}")
    idx = int(token)
    upper = length if allow_end else length - 1
    if idx < 0 or idx > upper:
        raise PatchError(f"Array index out of bounds: {idx} (length {length})")
    return idx


def resolve_pointer(doc: Any, pointer: str) -> Any:
    current = doc
    for token in parse_pointer(pointer):
        if isinstance(current, dict):
            if token not in current:
                raise PatchError(f"Object key not found: {token!r} in {pointer!r}")
            current = current[token]
        elif isinstance(current, list):
            idx = _parse_array_index(token, len(current), allow_end=False)
            current = current[idx]
        else:
            raise PatchError(f"Cannot traverse into scalar at {pointer!r}")
    return current


def _resolve_parent(doc: Any, tokens: list[str]) -> tuple[Any, str]:
    if not tokens:
        raise PatchError("Operation cannot target the document root directly")
    parent = doc
    for token in tokens[:-1]:
        if isinstance(parent, dict):
            if token not in parent:
                raise PatchError(f"Parent object key missing: {token!r}")
            parent = parent[token]
        elif isinstance(parent, list):
            idx = _parse_array_index(token, len(parent), allow_end=False)
            parent = parent[idx]
        else:
            raise PatchError(f"Parent is not a container at token {token!r}")
    return parent, tokens[-1]


def _values_equal(a: Any, b: Any) -> bool:
    if type(a) is not type(b):
        return False
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(_values_equal(a[k], b[k]) for k in a)
    if isinstance(a, list):
        return len(a) == len(b) and all(_values_equal(x, y) for x, y in zip(a, b))
    return a == b


def _op_add(doc: Any, path: str, value: Any) -> Any:
    tokens = parse_pointer(path)
    if not tokens:
        return copy.deepcopy(value)
    parent, last = _resolve_parent(doc, tokens)
    if isinstance(parent, dict):
        parent[last] = copy.deepcopy(value)
    elif isinstance(parent, list):
        idx = _parse_array_index(last, len(parent), allow_end=True)
        parent.insert(idx, copy.deepcopy(value))
    else:
        raise PatchError(f"Cannot add to scalar at {path!r}")
    return doc


def _op_remove(doc: Any, path: str) -> Any:
    tokens = parse_pointer(path)
    parent, last = _resolve_parent(doc, tokens)
    if isinstance(parent, dict):
        if last not in parent:
            raise PatchError(f"Key not found for remove: {path!r}")
        del parent[last]
    elif isinstance(parent, list):
        idx = _parse_array_index(last, len(parent), allow_end=False)
        del parent[idx]
    else:
        raise PatchError(f"Cannot remove from scalar at {path!r}")
    return doc


def _op_replace(doc: Any, path: str, value: Any) -> Any:
    tokens = parse_pointer(path)
    if not tokens:
        return copy.deepcopy(value)
    parent, last = _resolve_parent(doc, tokens)
    if isinstance(parent, dict):
        if last not in parent:
            raise PatchError(f"Key not found for replace: {path!r}")
        parent[last] = copy.deepcopy(value)
    elif isinstance(parent, list):
        idx = _parse_array_index(last, len(parent), allow_end=False)
        parent[idx] = copy.deepcopy(value)
    else:
        raise PatchError(f"Cannot replace on scalar at {path!r}")
    return doc


def apply_patch(doc: Any, patch: list[dict[str, Any]]) -> Any:
    """Apply an RFC 6902 patch atomically to a deep copy of `doc`."""
    if not isinstance(patch, list):
        raise PatchError("Patch document must be a JSON array of operations")
    working = copy.deepcopy(doc)
    for index, op_obj in enumerate(patch):
        if not isinstance(op_obj, dict) or "op" not in op_obj or "path" not in op_obj:
            raise PatchError(f"Invalid patch operation at index {index}: {op_obj!r}")
        op = op_obj["op"]
        path = op_obj["path"]

        if op == "add":
            if "value" not in op_obj:
                raise PatchError(f"Missing 'value' for add at index {index}")
            working = _op_add(working, path, op_obj["value"])
        elif op == "remove":
            working = _op_remove(working, path)
        elif op == "replace":
            if "value" not in op_obj:
                raise PatchError(f"Missing 'value' for replace at index {index}")
            working = _op_replace(working, path, op_obj["value"])
        elif op == "move":
            if "from" not in op_obj:
                raise PatchError(f"Missing 'from' for move at index {index}")
            src = op_obj["from"]
            if path.startswith(src + "/"):
                raise PatchError(f"Cannot move a path into its own child: {src!r} -> {path!r}")
            val = resolve_pointer(working, src)
            working = _op_remove(working, src)
            working = _op_add(working, path, val)
        elif op == "copy":
            if "from" not in op_obj:
                raise PatchError(f"Missing 'from' for copy at index {index}")
            val = resolve_pointer(working, op_obj["from"])
            working = _op_add(working, path, val)
        elif op == "test":
            if "value" not in op_obj:
                raise PatchError(f"Missing 'value' for test at index {index}")
            actual = resolve_pointer(working, path)
            if not _values_equal(actual, op_obj["value"]):
                raise PatchError(
                    f"Test failed at {path!r}: expected {op_obj['value']!r}, got {actual!r}"
                )
        else:
            raise PatchError(f"Unsupported patch op {op!r} at index {index}")
    return working


def diff_json(
    before: Any,
    after: Any,
    *,
    ignore_paths: set[str] | None = None,
    _tokens: list[str] | None = None,
) -> list[dict[str, Any]]:
    """Generate a deterministic RFC 6902 patch transforming `before` into `after`."""
    tokens = _tokens if _tokens is not None else []
    pointer = format_pointer(tokens)
    ignored = ignore_paths or set()
    if pointer in ignored:
        return []

    if _values_equal(before, after):
        return []

    ops: list[dict[str, Any]] = []
    if isinstance(before, dict) and isinstance(after, dict):
        for key in sorted(before.keys()):
            if key not in after:
                child_ptr = format_pointer(tokens + [key])
                if child_ptr not in ignored:
                    ops.append({"op": "remove", "path": child_ptr})
        for key in sorted(after.keys()):
            if key not in before:
                child_ptr = format_pointer(tokens + [key])
                if child_ptr not in ignored:
                    ops.append({"op": "add", "path": child_ptr, "value": copy.deepcopy(after[key])})
            else:
                ops.extend(diff_json(before[key], after[key], ignore_paths=ignored, _tokens=tokens + [key]))
        return ops

    if isinstance(before, list) and isinstance(after, list):
        common = min(len(before), len(after))
        for i in range(common):
            ops.extend(diff_json(before[i], after[i], ignore_paths=ignored, _tokens=tokens + [str(i)]))
        if len(before) > len(after):
            for i in range(len(before) - 1, len(after) - 1, -1):
                child_ptr = format_pointer(tokens + [str(i)])
                if child_ptr not in ignored:
                    ops.append({"op": "remove", "path": child_ptr})
        elif len(after) > len(before):
            for i in range(len(before), len(after)):
                child_ptr = format_pointer(tokens + [str(i)])
                if child_ptr not in ignored:
                    ops.append({"op": "add", "path": child_ptr, "value": copy.deepcopy(after[i])})
        return ops

    ops.append({"op": "replace", "path": pointer, "value": copy.deepcopy(after)})
    return ops


def reverse_patch(before: Any, after: Any, *, ignore_paths: set[str] | None = None) -> list[dict[str, Any]]:
    """Compute the inverse RFC 6902 patch that rolls `after` back to `before`."""
    return diff_json(after, before, ignore_paths=ignore_paths)


def _load_json(path: str) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="RFC 6901/6902 JSON Patch & Diff CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_diff = sub.add_parser("diff", help="Generate an RFC 6902 patch from two JSON files")
    p_diff.add_argument("before", help="Path to baseline JSON file")
    p_diff.add_argument("after", help="Path to target JSON file")
    p_diff.add_argument("--ignore", action="append", default=[], help="JSON Pointer to ignore (repeatable)")

    p_apply = sub.add_parser("apply", help="Apply an RFC 6902 patch JSON file to a document")
    p_apply.add_argument("doc", help="Path to source JSON file")
    p_apply.add_argument("patch", help="Path to RFC 6902 patch JSON file")

    p_rev = sub.add_parser("reverse", help="Generate rollback patch from after back to before")
    p_rev.add_argument("before", help="Path to baseline JSON file")
    p_rev.add_argument("after", help="Path to target JSON file")

    p_get = sub.add_parser("get", help="Lookup a value by RFC 6901 JSON Pointer")
    p_get.add_argument("doc", help="Path to JSON file")
    p_get.add_argument("pointer", help="RFC 6901 JSON Pointer (e.g., /service/ports/0)")

    args = parser.parse_args(argv)

    try:
        if args.command == "diff":
            patch = diff_json(_load_json(args.before), _load_json(args.after), ignore_paths=set(args.ignore))
            print(json.dumps(patch, indent=2))
        elif args.command == "apply":
            result = apply_patch(_load_json(args.doc), _load_json(args.patch))
            print(json.dumps(result, indent=2))
        elif args.command == "reverse":
            patch = reverse_patch(_load_json(args.before), _load_json(args.after))
            print(json.dumps(patch, indent=2))
        elif args.command == "get":
            value = resolve_pointer(_load_json(args.doc), args.pointer)
            print(json.dumps(value, indent=2))
    except PatchError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
