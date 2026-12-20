# Agent Fleet Monitor (HTML/CSS/JavaScript)

A zero-dependency interactive browser dashboard and simulation engine for **multi-agent fleet orchestration**, inspired by trending repositories on [GitHub Trending](https://github.com/trending) in December 2026 (`stablyai/orca`, `pingdotgg/t3code`, `morluto/rea`).

## Features

- **Dependency-aware task scheduler** (`engine.js`) modeling `planner`, `coder`, `reviewer`, and `tester` agents running concurrently with priority ordering.
- **Live SVG swimlane timeline** visualizing active, completed, and faulted task segments across agents in real time.
- **Fault injection & retry policies** — inject transient errors on any running agent to watch automatic retries, permanent failure after `maxRetries`, and manual task re-queuing.
- **Token & cost accounting** — role-weighted estimated USD cost and cumulative token tracking per agent and across the fleet.
- **Interactive task dispatch & controls** — Play/Pause (`Space`), Step (`S`), Reset (`R`), speed selector, per-agent Pause/Resume, and custom task dispatch form.

## Run in Browser

Open `index.html` directly in any modern browser (no build step or server required):

```bash
start index.html   # Windows PowerShell
```

## Run Verification Tests

The pure simulation engine (`engine.js`) works in both browser and Node.js. Verify it with Node's built-in test runner:

```bash
cd 2026-12-21-agent-fleet-monitor
node --test engine.test.js
```
