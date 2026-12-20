"""Zero-dependency .env parser, schema validator, secret redactor, and drift auditor."""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlparse


LINE_KEY_RE = re.compile(r"^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$")
BOOL_TRUE = {"true", "1", "yes", "on"}
BOOL_FALSE = {"false", "0", "no", "off"}


class ParseError(ValueError):
    """Raised when a .env file contains malformed syntax."""


@dataclass(frozen=True)
class ValidationIssue:
    """Represents a single schema validation error or warning."""

    key: str
    severity: str  # "error" | "warning"
    message: str


@dataclass(frozen=True)
class ValidationResult:
    """Structured result returned by validate_env."""

    valid: bool
    issues: list[ValidationIssue]
    resolved: dict[str, Any]
    redacted: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {
            "valid": self.valid,
            "error_count": sum(1 for issue in self.issues if issue.severity == "error"),
            "warning_count": sum(1 for issue in self.issues if issue.severity == "warning"),
            "issues": [asdict(issue) for issue in self.issues],
            "redacted": self.redacted,
        }


def _strip_unquoted_comment(raw: str) -> str:
    """Strip inline # comments from unquoted values when preceded by whitespace."""
    for idx, ch in enumerate(raw):
        if ch == "#" and (idx == 0 or raw[idx - 1].isspace()):
            return raw[:idx].rstrip()
    return raw.rstrip()


def _unescape_double_quoted(value: str) -> str:
    """Decode common escape sequences inside double-quoted .env values."""
    replacements = {
        "n": "\n",
        "r": "\r",
        "t": "\t",
        '"': '"',
        "\\": "\\",
    }
    out: list[str] = []
    i = 0
    while i < len(value):
        if value[i] == "\\" and i + 1 < len(value):
            nxt = value[i + 1]
            out.append(replacements.get(nxt, "\\" + nxt))
            i += 2
        else:
            out.append(value[i])
            i += 1
    return "".join(out)


def _parse_quoted_value(raw_val: str, quote: str, line_no: int) -> str:
    """Parse a single- or double-quoted value, allowing trailing # comments."""
    escaped = False
    for idx in range(1, len(raw_val)):
        ch = raw_val[idx]
        if quote == '"' and escaped:
            escaped = False
            continue
        if quote == '"' and ch == "\\":
            escaped = True
            continue
        if ch == quote:
            trailing = raw_val[idx + 1 :].strip()
            if trailing and not trailing.startswith("#"):
                raise ParseError(f"Line {line_no}: unexpected trailing text after closing quote")
            inner = raw_val[1:idx]
            return _unescape_double_quoted(inner) if quote == '"' else inner
    raise ParseError(f"Line {line_no}: unterminated {quote} quoted value")


def parse_env_text(text: str) -> dict[str, str]:
    """Parse .env formatted text into an ordered dictionary of strings."""
    env: dict[str, str] = {}
    for line_no, raw_line in enumerate(text.splitlines(), start=1):
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        match = LINE_KEY_RE.match(stripped)
        if not match:
            raise ParseError(f"Line {line_no}: invalid assignment syntax: {stripped!r}")
        key, raw_val = match.group(1), match.group(2).lstrip()
        if raw_val.startswith(('"', "'")):
            env[key] = _parse_quoted_value(raw_val, raw_val[0], line_no)
        else:
            env[key] = _strip_unquoted_comment(raw_val)
    return env


def mask_secret(value: Any) -> str:
    """Redact sensitive values while keeping minimal prefix length context."""
    text = str(value)
    if len(text) <= 4:
        return "****"
    return f"{text[:3]}***({len(text)} chars)"


def _coerce_value(key: str, raw: str, spec: dict[str, Any]) -> Any:
    """Validate and coerce a raw string value according to its field schema."""
    field_type = spec.get("type", "string")

    if field_type == "string":
        value: Any = raw
    elif field_type == "int":
        try:
            value = int(raw)
        except ValueError as exc:
            raise ValueError(f"expected int, got {raw!r}") from exc
    elif field_type == "float":
        try:
            value = float(raw)
        except ValueError as exc:
            raise ValueError(f"expected float, got {raw!r}") from exc
    elif field_type == "bool":
        lowered = raw.strip().lower()
        if lowered in BOOL_TRUE:
            value = True
        elif lowered in BOOL_FALSE:
            value = False
        else:
            raise ValueError(f"expected bool (true/false/1/0/yes/no/on/off), got {raw!r}")
    elif field_type == "port":
        try:
            value = int(raw)
        except ValueError as exc:
            raise ValueError(f"expected port integer, got {raw!r}") from exc
        if not (1 <= value <= 65535):
            raise ValueError(f"port {value} out of range 1..65535")
    elif field_type == "url":
        parsed = urlparse(raw)
        if parsed.scheme not in {"http", "https", "postgres", "postgresql", "redis"} or not parsed.netloc:
            raise ValueError(f"expected valid URL with scheme and host, got {raw!r}")
        value = raw
    elif field_type == "enum":
        choices = spec.get("choices", [])
        if raw not in choices:
            raise ValueError(f"expected one of {choices}, got {raw!r}")
        value = raw
    else:
        raise ValueError(f"unsupported schema type {field_type!r} for {key}")

    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "min" in spec and value < spec["min"]:
            raise ValueError(f"value {value} is below minimum {spec['min']}")
        if "max" in spec and value > spec["max"]:
            raise ValueError(f"value {value} exceeds maximum {spec['max']}")

    if isinstance(value, str):
        if "min_length" in spec and len(value) < spec["min_length"]:
            raise ValueError(f"length {len(value)} is below min_length {spec['min_length']}")
        if "pattern" in spec and not re.fullmatch(spec["pattern"], value):
            raise ValueError(f"value does not match pattern {spec['pattern']!r}")

    return value


def validate_env(
    env: dict[str, str],
    schema: dict[str, dict[str, Any]],
    *,
    strict: bool = False,
) -> ValidationResult:
    """Validate parsed .env entries against a schema dictionary."""
    issues: list[ValidationIssue] = []
    resolved: dict[str, Any] = {}
    redacted: dict[str, Any] = {}

    for key, spec in schema.items():
        is_secret = bool(spec.get("secret", False))
        required = bool(spec.get("required", False))
        has_default = "default" in spec

        if key not in env or env[key] == "":
            if required and not has_default:
                issues.append(ValidationIssue(key, "error", "missing required variable"))
                continue
            if has_default:
                val = spec["default"]
                resolved[key] = val
                redacted[key] = mask_secret(val) if is_secret else val
            continue

        try:
            val = _coerce_value(key, env[key], spec)
        except ValueError as err:
            issues.append(ValidationIssue(key, "error", str(err)))
            continue

        resolved[key] = val
        redacted[key] = mask_secret(val) if is_secret else val

    for extra_key in sorted(set(env) - set(schema)):
        severity = "error" if strict else "warning"
        issues.append(ValidationIssue(extra_key, severity, "undocumented variable not present in schema"))

    valid = not any(issue.severity == "error" for issue in issues)
    return ValidationResult(valid=valid, issues=issues, resolved=resolved, redacted=redacted)


def diff_envs(
    baseline: dict[str, str],
    target: dict[str, str],
    secret_keys: set[str] | None = None,
) -> dict[str, Any]:
    """Compare two .env dictionaries and mask any keys marked as secret."""
    secrets = secret_keys or set()
    baseline_keys = set(baseline)
    target_keys = set(target)

    def _display(k: str, v: str) -> str:
        if k in secrets or any(tok in k.upper() for tok in ("SECRET", "TOKEN", "PASSWORD", "KEY")):
            return mask_secret(v)
        return v

    missing_in_target = sorted(baseline_keys - target_keys)
    extra_in_target = sorted(target_keys - baseline_keys)
    changed = {
        k: {"baseline": _display(k, baseline[k]), "target": _display(k, target[k])}
        for k in sorted(baseline_keys & target_keys)
        if baseline[k] != target[k]
    }
    return {
        "missing_in_target": missing_in_target,
        "extra_in_target": extra_in_target,
        "changed": changed,
        "in_sync": not (missing_in_target or extra_in_target or changed),
    }


def generate_env_example(schema: dict[str, dict[str, Any]]) -> str:
    """Render a commented .env.example template from a schema definition."""
    lines: list[str] = ["# Auto-generated .env.example from schema"]
    for key, spec in schema.items():
        field_type = spec.get("type", "string")
        req_tag = "required" if spec.get("required") else "optional"
        desc = spec.get("description", "")
        comment_parts = [f"type={field_type}", req_tag]
        if "choices" in spec:
            comment_parts.append(f"choices={','.join(spec['choices'])}")
        if desc:
            comment_parts.append(desc)
        lines.append(f"# {' | '.join(comment_parts)}")

        if "default" in spec:
            default_val = spec["default"]
            rendered = str(default_val).lower() if isinstance(default_val, bool) else str(default_val)
        elif spec.get("secret"):
            rendered = "replace-with-secret"
        else:
            rendered = ""
        lines.append(f"{key}={rendered}")
    return "\n".join(lines) + "\n"


def _load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _print_validation_text(result: ValidationResult) -> None:
    status = "VALID" if result.valid else "INVALID"
    print(f"Validation Status: {status}")
    if result.issues:
        print("\nDiagnostics:")
        for issue in result.issues:
            print(f"  [{issue.severity.upper()}] {issue.key}: {issue.message}")
    print("\nRedacted Resolved Config:")
    for key, value in result.redacted.items():
        print(f"  {key} = {value!r}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="env_validator",
        description="Validate .env files against a JSON schema, redact secrets, and audit drift.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    val_p = sub.add_parser("validate", help="Validate a .env file against a JSON schema.")
    val_p.add_argument("--env", required=True, type=Path, help="Path to .env file.")
    val_p.add_argument("--schema", required=True, type=Path, help="Path to JSON schema file.")
    val_p.add_argument("--strict", action="store_true", help="Treat undocumented keys as errors.")
    val_p.add_argument("--json", action="store_true", help="Output machine-readable JSON.")

    diff_p = sub.add_parser("diff", help="Compare a baseline .env against a target .env.")
    diff_p.add_argument("--baseline", required=True, type=Path, help="Baseline .env path.")
    diff_p.add_argument("--target", required=True, type=Path, help="Target .env path.")
    diff_p.add_argument("--schema", type=Path, help="Optional schema JSON to identify secret keys.")
    diff_p.add_argument("--json", action="store_true", help="Output machine-readable JSON.")

    ex_p = sub.add_parser("example", help="Generate .env.example text from a JSON schema.")
    ex_p.add_argument("--schema", required=True, type=Path, help="Path to JSON schema file.")
    ex_p.add_argument("--out", type=Path, help="Optional output file path.")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        if args.command == "validate":
            env_data = parse_env_text(args.env.read_text(encoding="utf-8"))
            schema = _load_json(args.schema)
            result = validate_env(env_data, schema, strict=args.strict)
            if args.json:
                print(json.dumps(result.to_dict(), indent=2))
            else:
                _print_validation_text(result)
            return 0 if result.valid else 1

        if args.command == "diff":
            baseline = parse_env_text(args.baseline.read_text(encoding="utf-8"))
            target = parse_env_text(args.target.read_text(encoding="utf-8"))
            secret_keys: set[str] = set()
            if args.schema:
                schema = _load_json(args.schema)
                secret_keys = {k for k, spec in schema.items() if spec.get("secret")}
            diff_report = diff_envs(baseline, target, secret_keys=secret_keys)
            if args.json:
                print(json.dumps(diff_report, indent=2))
            else:
                print(f"In Sync: {diff_report['in_sync']}")
                print(f"Missing in target: {diff_report['missing_in_target']}")
                print(f"Extra in target:   {diff_report['extra_in_target']}")
                print(f"Changed values:    {diff_report['changed']}")
            return 0

        if args.command == "example":
            schema = _load_json(args.schema)
            rendered = generate_env_example(schema)
            if args.out:
                args.out.write_text(rendered, encoding="utf-8")
                print(f"Wrote {args.out}")
            else:
                print(rendered, end="")
            return 0
    except (OSError, ParseError, json.JSONDecodeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
