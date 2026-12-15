# Cron Schedule Inspector

A zero-dependency Node.js CLI and module for validating standard 5-field cron expressions (plus `@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly` macros), translating schedules into plain English, simulating upcoming trigger timestamps in any IANA timezone, and detecting simultaneous job collisions.

## Features

- **Strict cron parser**: Supports wildcards (`*`), lists (`1,15`), ranges (`9-17`), steps (`*/15`, `1-10/2`), named months (`JAN`–`DEC`), named weekdays (`SUN`–`SAT`), `7` as Sunday, and standard cron OR semantics when both day-of-month and day-of-week are constrained.
- **Plain-English explainer**: Converts cron expressions into readable summaries.
- **Timezone-aware next-run simulator**: Computes upcoming UTC and local trigger times using built-in `Intl.DateTimeFormat`.
- **Collision detector**: Scans a lookahead window across multiple jobs to surface timestamps where 2+ schedules fire at the same minute.

## Project Structure

```text
2026-12-15-cron-schedule-inspector/
├── package.json
├── sample-jobs.json
├── README.md
├── src/
│   ├── cron.js
│   └── cli.js
└── test/
    └── cron.test.js
```

## Usage

Inspect a cron expression:

```bash
node src/cli.js inspect "*/15 9-17 * * 1-5" --count 5 --tz Asia/Kolkata
node src/cli.js inspect "@daily" --tz America/New_York --json
```

Check for simultaneous schedule collisions in a job manifest:

```bash
node src/cli.js check-collisions --file sample-jobs.json --hours 24 --tz Asia/Kolkata
```

## Run Tests

```bash
node --test
```
