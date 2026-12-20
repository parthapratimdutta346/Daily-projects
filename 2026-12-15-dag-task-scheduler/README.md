# DAG Task & Build Dependency Scheduler

A zero-dependency Java 21 CLI and scheduling engine for validating directed acyclic task graphs (`.dag`), detecting dependency cycles with exact cycle paths, running Critical Path Method (CPM) analysis, and simulating worker-constrained parallel execution with an ASCII Gantt timeline.

## Features

- **Declarative `.dag` Parser**: Supports comments (`#`), duration units (`s` or plain integer seconds), and `after <dep1>, <dep2>` dependency lists.
- **Cycle & Reference Validation**: Rejects missing dependencies, duplicate task IDs, and cycles with the exact cycle path (e.g., `a -> b -> c -> a`).
- **Critical Path Method (CPM)**: Computes parallel execution waves, `ES`/`EF`/`LS`/`LF` timing windows, task slack, minimum unbounded makespan, and the zero-slack critical path.
- **N-Worker Simulation & Gantt Timeline**: Simulates execution across `--workers N` using slack-first priority scheduling and renders an ASCII Gantt chart, speedup ratio, and worker utilization percentage.
- **JSON Output**: Emits structured JSON via `--json` for CI/CD integration.

## Project Structure

```text
2026-12-15-dag-task-scheduler/
├── README.md
├── sample-pipeline.dag
├── src/
│   ├── TaskSpec.java
│   ├── DagParser.java
│   ├── DagAnalyzer.java
│   ├── WorkerSimulator.java
│   └── Main.java
└── test/
    └── DagSchedulerTest.java
```

## Compile & Run (Java 21)

Compile sources and tests into `out/`:

```bash
javac -d out src/*.java test/*.java
```

Run the built-in pipeline simulation (2 workers):

```bash
java -cp out dagscheduler.Main
```

Analyze `sample-pipeline.dag` or simulate with 3 parallel workers:

```bash
java -cp out dagscheduler.Main analyze --file sample-pipeline.dag
java -cp out dagscheduler.Main simulate --file sample-pipeline.dag --workers 3
java -cp out dagscheduler.Main simulate --file sample-pipeline.dag --workers 3 --json
```

## Run Verification Tests

```bash
java -cp out dagscheduler.DagSchedulerTest
```
