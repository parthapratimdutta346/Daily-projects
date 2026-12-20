# Env Schema Validator

Zero-dependency Python CLI and library for parsing `.env` files, validating environment configuration against a declarative JSON schema, redacting secrets in diagnostics, comparing drift between `.env` files, and generating `.env.example` templates.

## Features

- **`.env` parser**: Supports comments, blank lines, `export KEY=VALUE`, single-quoted literals, double-quoted escapes (`\n`, `\t`, `\"`, `\\`), and inline `#` comments.
- **Typed schema validation**: Validates `string`, `int`, `float`, `bool`, `port` (`1..65535`), `url`, and `enum` values with `required`, `default`, `min`, `max`, `min_length`, and `pattern` constraints.
- **Strict mode & secret redaction**: Flags undocumented variables as warnings (or errors with `--strict`) and masks `secret: true` fields in human and JSON output.
- **Drift audit (`diff`)**: Compares a baseline `.env` against a target `.env` to detect missing, extra, and changed keys while redacting sensitive values.
- **Template generation (`example`)**: Generates a commented `.env.example` directly from `sample.schema.json`.

## Project Structure

- `env_validator.py` — Parser, validator, redactor, diff engine, and CLI entrypoint
- `sample.schema.json` — Example configuration schema
- `sample.env` — Sample valid `.env` file
- `test_env_validator.py` — Unit and CLI tests (`unittest`)

## Usage

Run commands inside `2026-12-19-env-schema-validator`:

```bash
# Validate sample.env against sample.schema.json (strict mode)
python env_validator.py validate --env sample.env --schema sample.schema.json --strict

# Machine-readable JSON validation output
python env_validator.py validate --env sample.env --schema sample.schema.json --strict --json

# Generate a .env.example template from schema
python env_validator.py example --schema sample.schema.json

# Compare two .env files for drift
python env_validator.py diff --baseline sample.env --target sample.env --schema sample.schema.json
```

## Run Tests

```bash
python -m unittest test_env_validator.py -v
```
