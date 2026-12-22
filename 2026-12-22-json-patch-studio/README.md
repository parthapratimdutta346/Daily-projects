# JSON Patch Studio (Python)

Zero-dependency Python CLI and library implementing **RFC 6901 (JSON Pointer)** and **RFC 6902 (JSON Patch)** with deterministic diffing, atomic patch application, rollback patch generation, and ignored paths.

## Features

- **RFC 6901 JSON Pointer**: Proper `~0`/`~1` escaping, strict array index validation, and nested lookup (`get`).
- **RFC 6902 JSON Patch**: Supports `add`, `remove`, `replace`, `move`, `copy`, and `test` operations atomically on a deep copy (never mutates the input document on failure).
- **Structural Diff & Reverse Patch**: Generates deterministic RFC 6902 patch arrays transforming `before.json` → `after.json` (`diff`) or rolling back `after.json` → `before.json` (`reverse`).
- **Ignore Paths**: Skip volatile fields like timestamps with repeatable `--ignore /path` flags.

## Project Structure

- `json_patch.py` — RFC 6901/6902 engine and CLI entrypoint
- `before.json` / `after.json` — Sample config documents
- `test_json_patch.py` — `unittest` verification suite

## Usage

Run commands inside `2026-12-22-json-patch-studio`:

```bash
# Compute RFC 6902 diff between before.json and after.json
python json_patch.py diff before.json after.json

# Compute diff while ignoring a volatile field
python json_patch.py diff before.json after.json --ignore /replicas

# Generate rollback patch (after.json -> before.json)
python json_patch.py reverse before.json after.json

# Lookup a value via RFC 6901 JSON Pointer
python json_patch.py get after.json /routes/2
```

## Run Tests

```bash
python -m unittest test_json_patch.py -v
```
