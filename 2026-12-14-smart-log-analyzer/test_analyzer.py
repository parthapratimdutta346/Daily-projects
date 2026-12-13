"""Unit tests for Smart Log Analyzer."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from analyzer import analyze_lines, format_report

SAMPLE_LOGS = """2026-12-14T10:00:00Z INFO [auth] User login succeeded
2026-12-14T10:00:05Z WARN [api] High response latency detected
2026-12-14T10:00:10Z ERROR [db] Connection timeout to primary node
2026-12-14T10:00:15Z ERROR [db] Connection timeout to primary node
2026-12-14T10:00:20Z CRITICAL [api] Circuit breaker opened
malformed line without timestamp
"""


class TestLogAnalyzer(unittest.TestCase):
    def test_analyze_lines_counts_levels_and_errors(self) -> None:
        summary = analyze_lines(SAMPLE_LOGS.splitlines(), top_n=2)
        self.assertEqual(summary.total_lines, 6)
        self.assertEqual(summary.parsed_lines, 5)
        self.assertEqual(summary.unparsed_lines, 1)
        self.assertEqual(summary.levels["WARNING"], 1)
        self.assertEqual(summary.levels["ERROR"], 2)
        self.assertEqual(summary.levels["CRITICAL"], 1)
        self.assertEqual(summary.error_rate_percent, 60.0)
        self.assertEqual(
            summary.top_errors,
            [
                {"message": "Connection timeout to primary node", "count": 2},
                {"message": "Circuit breaker opened", "count": 1},
            ],
        )

    def test_format_report_contains_key_sections(self) -> None:
        summary = analyze_lines(SAMPLE_LOGS.splitlines())
        report = format_report(summary)
        self.assertIn("Log Analysis Summary", report)
        self.assertIn("Connection timeout to primary node", report)

    def test_cli_json_output(self) -> None:
        script_path = Path(__file__).with_name("analyzer.py")
        with tempfile.TemporaryDirectory() as tmpdir:
            log_path = Path(tmpdir) / "app.log"
            log_path.write_text(SAMPLE_LOGS, encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(script_path), str(log_path), "--json"],
                capture_output=True,
                text=True,
                check=True,
            )
        payload = json.loads(result.stdout)
        self.assertEqual(payload["parsed_lines"], 5)
        self.assertEqual(payload["services"]["db"], 2)


if __name__ == "__main__":
    unittest.main()
