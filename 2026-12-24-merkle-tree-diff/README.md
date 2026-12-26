# Merkle Tree Sync & Audit Proof Engine (Java 21)

A zero-dependency Java 21 library and CLI implementing a **canonical Binary Radix Merkle Tree** for anti-entropy replica diffing, compact cryptographic inclusion proofs, and ASCII tree inspection.

## Why Binary Radix Merkle Trees?

In a positional array-based Merkle tree, inserting or removing a single key shifts every subsequent leaf index, invalidating almost all internal node hashes. By routing each entry using its `SHA-256(key)` bit-prefix in a compressed binary radix trie:

- **Canonical roots:** Root hashes are strictly deterministic regardless of insertion order.
- **True `O(k log N)` anti-entropy diffing:** Additions, removals, and modifications only mutate hashes along the affected key's root-to-leaf path, allowing two replicas to skip unchanged subtrees in `O(1)` hash comparisons.
- **Domain-separated SHA-256 hashing:**
  - Leaf: `SHA-256(0x00 || len(key) || key || len(value) || value)`
  - Branch: `SHA-256(0x01 || splitBit || leftHash || rightHash)`
  - Empty tree: `SHA-256("")`
- **Compact inclusion proofs:** Prove a `(key, value)` pair belongs to a root hash using `O(log N)` sibling hashes and bit-split checks without transmitting the full dataset.

## Requirements

- Java 21+ (uses `record`, `sealed interface`, and pattern-matching `switch`)

## Compile, Test, and Run

```bash
cd 2026-12-24-merkle-tree-diff

# Compile sources
javac MerkleTree.java Main.java MerkleTreeTest.java

# Run zero-dependency verification test suite
java MerkleTreeTest

# Run built-in replica sync & proof verification demo
java Main
```

## CLI Commands

```bash
# Inspect a key=value file and render its ASCII Merkle tree
java Main inspect replica-a.kv

# Diff two key=value snapshots and report hash comparison savings
java Main diff replica-a.kv replica-b.kv

# Generate and self-verify an inclusion proof for a key
java Main prove replica-a.kv shard:019:config

# Verify a proof offline from root hash, key, value, and step specification
java Main verify <rootHex> <key> <value> <stepsSpec|empty>
```

Key-value files use simple `key=value` lines (blank lines and `#` comments are ignored).

## Verification Output

`java MerkleTreeTest` verifies:
- Empty and single-leaf trees
- Insertion-order independence of canonical root hashes
- Length-prefixed leaf hashing against boundary collisions (`("ab","c")` vs `("a","bc")`)
- Inclusion proof verification and rejection of tampered keys, values, sibling hashes, and directions
- Top-down anti-entropy diffing across `ADDED`, `REMOVED`, and `MODIFIED` keys with >90% hash comparison savings on 500-key clusters
- End-to-end CLI subcommands (`demo`, `diff`, `prove`, `verify`)
