# SemVer Release Planner

Zero-dependency Node.js CLI and library for parsing SemVer 2.0.0 versions, evaluating version ranges, analyzing Conventional Commits, recommending the next release bump, and generating grouped Markdown changelogs.

## Features

- **Strict SemVer 2.0.0 parser & comparator**: Supports `MAJOR.MINOR.PATCH`, prerelease identifiers (numeric vs alphanumeric precedence), and build metadata.
- **Range matcher (`check`)**: Evaluates caret (`^`), tilde (`~`), wildcards (`1.x`, `1.2.*`), comparators (`>=`, `<=`, `>`, `<`, `=`), and OR (`||`) unions.
- **Release planner (`bump`)**: Parses Conventional Commits (`feat`, `fix`, `perf`, `docs`, `chore`, `refactor`, `!`, `BREAKING CHANGE:`) and computes the next SemVer version, including `0.x.y` breaking-change semantics.
- **Changelog generator (`changelog`)**: Produces clean, grouped Markdown release notes.

## Project Structure

```text
2026-12-20-semver-release-planner/
├── package.json
├── sample-commits.txt
├── README.md
├── src/
│   ├── semver.js
│   └── cli.js
└── test/
    └── semver.test.js
```

## Usage

Run commands inside `2026-12-20-semver-release-planner`:

```bash
# Compare two versions
node src/cli.js compare 1.10.0 1.2.3

# Check whether a version satisfies a range
node src/cli.js check 1.5.2 "^1.2.3"

# Recommend next release version from Conventional Commits
node src/cli.js bump 1.2.3 --commits sample-commits.txt
node src/cli.js bump 1.2.3 --commits sample-commits.txt --json

# Generate Markdown changelog
node src/cli.js changelog 1.2.3 --commits sample-commits.txt
```

## Run Tests

```bash
node --test
```
