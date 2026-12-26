# Raft Consensus Simulator (Node.js)

Zero-dependency Node.js discrete-tick **Raft** distributed consensus engine, deterministic network simulator, and CLI implementing leader election, log replication, network partition/heal, node crash/recovery, and safety invariant verification.

## Features

- **Leader Election & Safety**: Randomized seeded election timeouts (`Mulberry32` PRNG), single-vote-per-term rule, and Raft's up-to-date log check (`lastLogTerm`, `lastLogIndex`) so stale candidates cannot win.
- **Log Replication & Reconciliation**: `AppendEntries` RPC with `prevLogIndex` / `prevLogTerm` consistency checks, conflicting suffix truncation, and current-term majority commit advancement.
- **Fault Injection Simulator**: Supports symmetric/asymmetric network partitions (`partition` / `heal`), packet drops (`dropRate`), and node crash/revival (`killNode` / `reviveNode`).
- **State Machine & Invariant Checker**: Applies committed `SET`/`DEL`/`NOOP` commands to per-node key-value state machines and verifies Election Safety and State Machine Safety across every committed index.

## Project Structure

- `raft.js` — Core `RaftNode`, `RaftCluster`, seeded PRNG, and invariant verifier
- `cli.js` — CLI runner (`demo`, `simulate`, and `verify` modes, optional `--json` output)
- `raft.test.js` — Unit and multi-seed fault-injection test suite using `node:test`

## Usage

Run commands inside `2026-12-26-raft-consensus-sim`:

```bash
# Run the 5-node partition & recovery demo
node cli.js demo

# Run a custom simulation with partition/heal and packet drop
node cli.js simulate --nodes 5 --ticks 150 --seed 42 --drop-rate 0.05 --partition-at 50 --heal-at 100

# Run multi-seed invariant verification across 3, 5, and 7 nodes
node cli.js verify
```

## Run Tests

```bash
node --test raft.test.js
```
