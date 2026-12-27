# Okapi BM25 Inverted Index & Search Engine (Java 21)

A zero-dependency Java 21 full-text inverted index and Okapi BM25 ranking engine featuring positional phrase matching, boolean `+required` / `-excluded` query modifiers, tombstone-based soft deletes with compaction, contextual snippet highlighting, and per-term score explainability.

## Architecture

- **`Tokenizer.java`**: Normalizes text, strips configurable stopwords, applies lightweight deterministic suffix stemming, and preserves exact character offsets `[startOffset, endOffset)` alongside token positions.
- **`InvertedIndex.java`**: Maintains positional postings lists (`docId`, `termFrequency`, `positions[]`, `startOffsets[]`, `endOffsets[]`), tracks active token statistics (`avgdl`), and supports document replacement, soft-delete tombstones, and `compact()`.
- **`QueryEngine.java`**: Parses multi-term, `"exact phrase"`, and `+required` / `-excluded` queries; computes Okapi BM25 scores:
  $$\text{score}(D, Q) = \sum_{q \in Q} \text{IDF}(q) \cdot \frac{f(q, D) \cdot (k_1 + 1)}{f(q, D) + k_1 \cdot (1 - b + b \cdot \frac{|D|}{\text{avgdl}})}$$
  with Robertson-Sparck Jones IDF $\ln\left(1 + \frac{N - \text{df} + 0.5}{\text{df} + 0.5}\right)$, per-term explanations, and `[highlighted]` snippets.
- **`Main.java`**: CLI demo showcasing corpus telemetry, BM25 ranking explanations, phrase search, boolean exclusions, and tombstone compaction.
- **`SearchEngineTest.java`**: Standalone zero-dependency unit test suite.

## Requirements

- Java 21 (JDK 17+ compatible)

## Compile, Test, and Run

```bash
cd 2026-12-27-bm25-search-engine

# Compile all sources
javac Tokenizer.java InvertedIndex.java QueryEngine.java Main.java SearchEngineTest.java

# Run unit tests
java SearchEngineTest

# Run default CLI showcase
java Main

# Run a custom query with BM25 term explanations
java Main --query "\"bloom filter\" +compaction" --k1 1.5 --b 0.75 --top 5 --explain
```
