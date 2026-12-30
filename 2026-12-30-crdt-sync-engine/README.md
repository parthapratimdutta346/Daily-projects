# CRDT & Delta-State Sync Engine (Node.js)

Zero-dependency Node.js implementation of **Conflict-Free Replicated Data Types (CRDTs)** with delta-state synchronization, network partition simulation, and semilattice law verification.

## Features

- **State & Delta-State CRDTs**:
  - `GCounter` — Grow-only per-node vector counter.
  - `PNCounter` — Positive-negative counter supporting increments and decrements.
  - `LWWRegister` — Last-Write-Wins register using `(timestamp, nodeId)` deterministic tie-breaking.
  - `ORSet` — Observed-Remove Set with unique per-addition tags (`add-wins` semantics under concurrent `add`/`remove`).
  - `LWWMap` — Last-Write-Wins key-value map with tombstone deletes.
- **Multi-Replica Partition & Gossip Simulator (`SyncCluster`)**: Simulates isolated/partitioned replicas performing concurrent offline edits, followed by delta-state gossip and full convergence checks.
- **Algebraic Verification (`verifySemilatticeLaws`)**: Verifies commutativity (`A ⊔ B = B ⊔ A`), associativity (`(A ⊔ B) ⊔ C = A ⊔ (B ⊔ C)`), and idempotency (`A ⊔ A = A`) across all 5 CRDT types.

## Project Structure

- `crdt.js` — CRDT implementations, `ReplicaNode`, `SyncCluster`, and semilattice law verifier
- `cli.js` — CLI runner (`demo` and `verify` commands with `--json` support)
- `crdt.test.js` — `node:test` suite covering all CRDT types, concurrency semantics, partition/heal convergence, algebraic laws, and CLI execution

## Usage

Run commands inside `2026-12-30-crdt-sync-engine`:

```bash
# Run offline partition + delta-sync convergence demo
node cli.js demo

# Verify commutativity, associativity, and idempotency across all CRDT types
node cli.js verify

# Output JSON
node cli.js demo --json
```

## Run Tests

```bash
node --test crdt.test.js
```
