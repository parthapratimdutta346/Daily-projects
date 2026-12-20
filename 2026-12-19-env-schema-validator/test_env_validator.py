"""Unit and CLI tests for env_validator."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from env_validator import (
    ParseError,
    diff_envs,
    generate_env_example,
    main,
    mask_secret,
    parse_env_text,
    validate_env,
)


PROJECT_DIR = Path(__file__).resolve().parent


class EnvValidatorTests(unittest.TestCase):
    def test_parse_env_quotes_exports_and_comments(self) -> None:
        raw = """
        # leading comment
        export APP_NAME="Daily \\"App\\"\\nLine2"
        SINGLE='literal\\nvalue' # trailing comment
        PLAIN=hello # inline comment
        HASH_IN_VAL=abc#123
        EMPTY=
        """
        parsed = parse_env_text(raw)
        self.assertEqual(parsed["APP_NAME"], 'Daily "App"\nLine2')
        self.assertEqual(parsed["SINGLE"], r"literal\nvalue")
        self.assertEqual(parsed["PLAIN"], "hello")
        self.assertEqual(parsed["HASH_IN_VAL"], "abc#123")
        self.assertEqual(parsed["EMPTY"], "")

    def test_parse_env_rejects_unterminated_quote(self) -> None:
        with self.assertRaises(ParseError):
            parse_env_text('KEY="unterminated')

    def test_validate_coerces_types_applies_defaults_and_masks_secrets(self) -> None:
        schema = json.loads((PROJECT_DIR / "sample.schema.json").read_text(encoding="utf-8"))
        env = parse_env_text((PROJECT_DIR / "sample.env").read_text(encoding="utf-8"))
        result = validate_env(env, schema, strict=True)

        self.assertTrue(result.valid)
        self.assertEqual(result.issues, [])
        self.assertEqual(result.resolved["PORT"], 8443)
        self.assertIs(result.resolved["DEBUG"], False)
        self.assertEqual(result.resolved["WORKERS"], 8)
        self.assertAlmostEqual(result.resolved["REQUEST_TIMEOUT_SEC"], 12.5)
        self.assertTrue(result.redacted["API_KEY"].startswith("sk_***("))
        self.assertNotIn("AbCdEf123456", result.redacted["API_KEY"])

    def test_validate_reports_missing_bounds_enum_and_strict_extra(self) -> None:
        schema = {
            "PORT": {"type": "port", "required": True},
            "MODE": {"type": "enum", "choices": ["dev", "prod"], "required": True},
            "WORKERS": {"type": "int", "min": 1, "max": 8},
            "TOKEN": {"type": "string", "required": True, "secret": True},
        }
        env = {
            "PORT": "70000",
            "MODE": "qa",
            "WORKERS": "0",
            "EXTRA_VAR": "123",
        }
        result = validate_env(env, schema, strict=True)
        self.assertFalse(result.valid)
        by_key = {issue.key: issue for issue in result.issues}
        self.assertEqual(by_key["PORT"].severity, "error")
        self.assertEqual(by_key["MODE"].severity, "error")
        self.assertEqual(by_key["WORKERS"].severity, "error")
        self.assertEqual(by_key["TOKEN"].severity, "error")
        self.assertEqual(by_key["EXTRA_VAR"].severity, "error")

    def test_diff_envs_masks_secrets_and_detects_drift(self) -> None:
        baseline = {"APP_ENV": "staging", "API_SECRET": "super_secret_1", "OLD_FLAG": "true"}
        target = {"APP_ENV": "production", "API_SECRET": "super_secret_2", "NEW_FLAG": "1"}
        report = diff_envs(baseline, target, secret_keys={"API_SECRET"})

        self.assertFalse(report["in_sync"])
        self.assertEqual(report["missing_in_target"], ["OLD_FLAG"])
        self.assertEqual(report["extra_in_target"], ["NEW_FLAG"])
        self.assertEqual(report["changed"]["APP_ENV"], {"baseline": "staging", "target": "production"})
        self.assertEqual(
            report["changed"]["API_SECRET"],
            {"baseline": mask_secret("super_secret_1"), "target": mask_secret("super_secret_2")},
        )

    def test_generate_env_example_and_cli_roundtrip(self) -> None:
        schema = json.loads((PROJECT_DIR / "sample.schema.json").read_text(encoding="utf-8"))
        example_text = generate_env_example(schema)
        self.assertIn("PORT=8080", example_text)
        self.assertIn("API_KEY=replace-with-secret", example_text)

        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / ".env.example"
            code = main(["example", "--schema", str(PROJECT_DIR / "sample.schema.json"), "--out", str(out_path)])
            self.assertEqual(code, 0)
            self.assertTrue(out_path.exists())

            val_code = main(
                [
                    "validate",
                    "--env",
                    str(PROJECT_DIR / "sample.env"),
                    "--schema",
                    str(PROJECT_DIR / "sample.schema.json"),
                    "--strict",
                    "--json",
                ]
            )
            self.assertEqual(val_code, 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
