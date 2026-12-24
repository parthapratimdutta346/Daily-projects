# Merkle Tree Anti-Entropy Sync & Proof Engine (Java 21)

A zero-dependency Java 21 library and CLI implementing **SHA-256 Merkle trees** with RFC 6962-style domain separation, compact **O(log N) inclusion proofs**, **anti-entropy replica diffing** with subtree skipping, and **ASCII tree visualization**.

## Features

- **Domain-separated SHA-256 hashing**: Uses distinct leaf (`0x00`) and internal node (`0x01`) prefixes to prevent second-preimage attacks.
- **Canonical key-sorted trees**: Replicas with identical key-value maps produce identical root hashes regardless of insertion order.
- **Inclusion proofs & tamper detection**: Generates `O(log N)` sibling proof paths (`generateProof`) and verifies key-value integrity against a root hash (`verifyProof`).
- **Anti-entropy tree diffing**: Compares two replicas (`diff`) and skips identical subtrees in `O(1)` while pinpointing `modified`, `added`, and `removed` keys and reporting exact node comparisons vs. naive full-table scans.
- **ASCII tree visualization**: Renders root, internal key-range bounds, leaf hashes, and `*DIFF*` markers on divergent branches.

## Requirements

- Java 21 (or any JDK 17+ supporting records and switch expressions)

## Compile, Test, and Run

```bash
cd 2026-12-24-merkle-tree-sync

# Compile sources
javac MerkleTree.java Main.java MerkleTreeTest.java

# Run unit and CLI tests
java MerkleTreeTest

# Run default demo & 1,024-key anti-entropy scale benchmark
java Main

# Render an ASCII Merkle tree
java Main tree --entries a=1,b=2,c=3,d=4

# Generate and verify an inclusion proof (or test tamper rejection with --tamper)
java Main proof --entries cfg:ttl=60,cfg:pool=16,cfg:mode=prod --key cfg:pool

# Diff two replica states or simulate cluster-scale drift
java Main diff --left a=1,b=2,c=3,d=4 --right a=1,b=9,c=3,d=4
java Main diff --size 1024 --mutations 3
```

## Example Output

Running `java Main` prints:
1. Root hashes for two 8-key configuration replicas (`Replica A` vs drifted `Replica B`).
2. An ASCII Merkle tree highlighting the divergent branch with `*DIFF*`.
3. Anti-entropy diff results (`modified`, `added`, `removed`, nodes compared, subtrees skipped, and bandwidth saved).
4. An `O(log N)` inclusion proof check demonstrating acceptance of valid data and rejection of a tampered value.
5. A 1,024-key cluster drift simulation showing `>95%` sync reduction compared to scanning all entries.
