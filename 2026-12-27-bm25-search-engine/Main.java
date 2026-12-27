import java.util.List;
import java.util.Locale;

/**
 * CLI demo and query runner for the zero-dependency Okapi BM25 search engine.
 */
public final class Main {

    public static void main(String[] args) {
        String customQuery = null;
        double k1 = 1.5;
        double b = 0.75;
        int topK = 5;
        boolean explain = false;

        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--query", "-q" -> {
                    if (i + 1 < args.length) {
                        customQuery = args[++i];
                    }
                }
                case "--k1" -> {
                    if (i + 1 < args.length) {
                        k1 = Double.parseDouble(args[++i]);
                    }
                }
                case "--b" -> {
                    if (i + 1 < args.length) {
                        b = Double.parseDouble(args[++i]);
                    }
                }
                case "--top" -> {
                    if (i + 1 < args.length) {
                        topK = Integer.parseInt(args[++i]);
                    }
                }
                case "--explain" -> explain = true;
                case "--help", "-h" -> {
                    printUsage();
                    return;
                }
                default -> {
                    System.err.println("Unknown option: " + args[i]);
                    printUsage();
                    System.exit(1);
                }
            }
        }

        InvertedIndex index = buildSampleCorpus();
        QueryEngine engine = new QueryEngine(index, new QueryEngine.BM25Config(k1, b));

        System.out.println("=== Okapi BM25 Inverted Index & Search Engine ===");
        printStats("Initial Index Telemetry", index.stats());

        if (customQuery != null) {
            runDemoQuery(engine, customQuery, topK, explain);
            return;
        }

        // Showcase multi-term BM25 ranking, exact phrase matching, and boolean filtering
        runDemoQuery(engine, "raft consensus leader election", topK, true);
        runDemoQuery(engine, "\"bloom filter\" compaction", topK, explain);
        runDemoQuery(engine, "+hash -raft", topK, explain);

        // Demonstrate soft-delete tombstones and compaction
        System.out.println("\n--- Tombstone & Compaction Demo ---");
        boolean deleted = index.deleteDocument("doc-04");
        System.out.println("Soft-deleted doc-04: " + deleted);
        printStats("After Soft-Delete (Before Compact)", index.stats());
        int purged = index.compact();
        System.out.println("Compacted tombstones purged: " + purged);
        printStats("After Compaction", index.stats());
        runDemoQuery(engine, "\"bloom filter\" compaction", topK, false);
    }

    private static void runDemoQuery(QueryEngine engine, String query, int topK, boolean explain) {
        System.out.printf(Locale.ROOT, "%nQuery: %s (top=%d)%n", query, topK);
        List<QueryEngine.SearchResult> results = engine.search(query, topK);
        if (results.isEmpty()) {
            System.out.println("  (no matching documents)");
            return;
        }
        int rank = 1;
        for (QueryEngine.SearchResult hit : results) {
            System.out.printf(Locale.ROOT, "  %d. [%s] %s  (score=%.4f)%n",
                    rank++, hit.docId(), hit.title(), hit.score());
            System.out.println("     " + hit.snippet());
            if (explain) {
                for (QueryEngine.TermExplanation exp : hit.explanations()) {
                    System.out.printf(Locale.ROOT,
                            "       - term=%-12s df=%d tf=%d idf=%.4f tfNorm=%.4f contrib=%.4f%n",
                            exp.term(), exp.docFreq(), exp.termFreq(), exp.idf(), exp.tfComponent(), exp.score());
                }
            }
        }
    }

    private static void printStats(String label, InvertedIndex.IndexStats stats) {
        System.out.printf(Locale.ROOT,
                "%s: activeDocs=%d, tombstones=%d, uniqueTerms=%d, postings=%d, tokens=%d, avgdl=%.2f%n",
                label, stats.activeDocuments(), stats.tombstonedDocuments(),
                stats.uniqueTerms(), stats.totalPostings(), stats.totalTokens(), stats.averageDocLength());
    }

    private static InvertedIndex buildSampleCorpus() {
        InvertedIndex index = new InvertedIndex();
        index.indexDocument("doc-01",
                "Raft Consensus Leader Election",
                "Raft separates consensus into leader election, log replication, and safety. "
                        + "When followers time out without heartbeats, a candidate requests votes for leader election.");
        index.indexDocument("doc-02",
                "Consistent Hashing Ring Partitioning",
                "Consistent hashing places storage nodes and keys onto a circular ring using virtual nodes "
                        + "so adding or removing servers minimizes key movement across shards.");
        index.indexDocument("doc-03",
                "LSM Tree Compaction and SSTables",
                "Log-structured merge trees buffer writes in a memtable and flush sorted immutable SSTables. "
                        + "Background compaction merges SSTables and discards tombstone deletes.");
        index.indexDocument("doc-04",
                "Bloom Filter Tuning for SSTable Lookups",
                "A bloom filter prevents unnecessary disk seeks during point lookups before compaction merges "
                        + "overlapping SSTable levels in write-heavy storage engines.");
        index.indexDocument("doc-05",
                "B+ Tree Index Page Splits",
                "B+ trees keep all record payloads in linked leaf pages for fast range scans while internal "
                        + "nodes route key comparisons without hash collisions.");
        index.indexDocument("doc-06",
                "Circuit Breakers and Consensus Heartbeats",
                "Distributed services pair circuit breakers with exponential backoff while consensus clusters "
                        + "rely on periodic heartbeats to detect partitioned leaders without false failovers.");
        return index;
    }

    private static void printUsage() {
        System.out.println("Usage: java Main [--query \"<text>\"] [--k1 <double>] [--b <double>] [--top <int>] [--explain]");
    }
}
