"""Smart Log Analyzer CLI for summarizing structured application logs."""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable

LOG_PATTERN = re.compile(
    r"^(?P<timestamp>\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\s+"
    r"(?P<level>DEBUG|INFO|WARNING|WARN|ERROR|CRITICAL)\s+"
    r"(?:\[(?P<service>[^\]]+)\]\s+)?"
    r"(?P<message>.+)$"
)


@dataclass
class LogSummary:
    """Aggregated statistics extracted from log lines."""

    total_lines: int
    parsed_lines: int
    unparsed_lines: int
    levels: dict[str, int]
    services: dict[str, int]
    top_errors: list[dict[str, object]]
    error_rate_percent: float


def normalize_level(level: str) -> str:
    """Normalize equivalent log level aliases."""
    return "WARNING" if level == "WARN" else level


def analyze_lines(lines: Iterable[str], top_n: int = 5) -> LogSummary:
    """Parse log lines and compute level counts, service counts, and top errors."""
    total_lines = 0
    parsed_lines = 0
    levels: Counter[str] = Counter()
    services: Counter[str] = Counter()
    errors: Counter[str] = Counter()

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue
        total_lines += 1

        match = LOG_PATTERN.match(line)
        if not match:
            continue

        parsed_lines += 1
        level = normalize_level(match.group("level"))
        levels[level] += 1

        service = match.group("service") or "default"
        services[service] += 1

        if level in {"ERROR", "CRITICAL"}:
            errors[match.group("message").strip()] += 1

    error_count = levels["ERROR"] + levels["CRITICAL"]
    error_rate = round((error_count / parsed_lines) * 100, 2) if parsed_lines else 0.0

    return LogSummary(
        total_lines=total_lines,
        parsed_lines=parsed_lines,
        unparsed_lines=total_lines - parsed_lines,
        levels=dict(levels),
        services=dict(services),
        top_errors=[{"message": msg, "count": count} for msg, count in errors.most_common(top_n)],
        error_rate_percent=error_rate,
    )


def format_report(summary: LogSummary) -> str:
    """Format a LogSummary into a human-readable report."""
    lines = [
        "=== Log Analysis Summary ===",
        f"Total non-empty lines : {summary.total_lines}",
        f"Parsed entries        : {summary.parsed_lines}",
        f"Unparsed lines        : {summary.unparsed_lines}",
        f"Error rate            : {summary.error_rate_percent:.2f}%",
        "",
        "Levels:",
    ]
    for level, count in sorted(summary.levels.items()):
        lines.append(f"  - {level}: {count}")

    lines.append("")
    lines.append("Services:")
    for service, count in sorted(summary.services.items()):
        lines.append(f"  - {service}: {count}")

    if summary.top_errors:
        lines.append("")
        lines.append("Top Errors:")
        for item in summary.top_errors:
            lines.append(f"  - ({item['count']}x) {item['message']}")

    return "\n".join(lines)


def main() -> int:
    """CLI entrypoint."""
    parser = argparse.ArgumentParser(description="Analyze structured application log files.")
    parser.add_argument("logfile", type=Path, help="Path to the log file to analyze.")
    parser.add_argument("--top", type=int, default=5, help="Number of top errors to display.")
    parser.add_argument("--json", action="store_true", dest="as_json", help="Output summary as JSON.")
    args = parser.parse_args()

    with args.logfile.open("r", encoding="utf-8") as handle:
        summary = analyze_lines(handle, top_n=args.top)

    if args.as_json:
        print(json.dumps(asdict(summary), indent=2))
    else:
        print(format_report(summary))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
