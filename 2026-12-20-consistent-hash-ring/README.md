# Consistent Hash Ring Simulator (Java 21)

A zero-dependency Java 21 library and CLI simulator implementing **consistent hashing with virtual nodes**, weighted capacity, replica preference lists, distribution analytics, and side-by-side rebalance comparisons against naive modulo hashing.

## Features

- **Deterministic 64-bit ring hashing** via SHA-256 (`ConsistentHashRing.hash`) so key placement is consistent across JVM runs.
- **Virtual nodes (vnodes)** for smooth, low-skew load distribution across physical nodes.
- **Weighted nodes** via custom virtual node counts (`addNode(node, vnodes)`).
- **Replication preference lists** (`getNodes(key, replicas)`) returning distinct physical nodes clockwise around the ring with wrap-around.
- **Rebalance comparison** reporting exact key movement percentages versus ideal `1/N` migration and naive `hash % N` modulo hashing.
- **CLI & ASCII visualization** with zero external dependencies.

## Requirements

- Java 21 (or any JDK supporting records and pattern-free switch expressions, Java 17+)

## Compile, Test, and Run

```bash
cd 2026-12-20-consistent-hash-ring

# Compile all sources
javac ConsistentHashRing.java Main.java ConsistentHashRingTest.java

# Run unit tests
java ConsistentHashRingTest

# Run default simulation demo
java Main

# Look up a specific key and replica list
java Main lookup user:42 --nodes cache-a,cache-b,cache-c,cache-d --vnodes 150 --replicas 3

# Run a custom cluster simulation
java Main simulate --nodes s1,s2,s3,s4 --vnodes 200 --keys 10000 --add s5 --remove s2
```

## Example Output

Running `java Main` shows:
1. Initial distribution bar chart across 4 nodes (`min`, `max`, `mean`, `stdDev`, `skew`).
2. Key migration after adding `cache-e` compared against naive modulo hashing.
3. Key migration after removing `cache-b` compared against naive modulo hashing.
4. Sample 3-way replica preference lists for example keys.
