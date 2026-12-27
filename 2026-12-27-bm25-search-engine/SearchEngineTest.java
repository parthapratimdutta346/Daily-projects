import java.util.List;
import java.util.Locale;

/**
 * Zero-dependency test suite for Tokenizer, InvertedIndex, and QueryEngine.
 */
public final class SearchEngineTest {

    private static int passed = 0;

    public static void main(String[] args) {
        testTokenizerNormalizationAndOffsets();
        testExactBm25ScoreCalculation();
        testLengthNormalizationRanksConciseMatchHigher();
        testExactPhraseMatchingAndPositionOrdering();
        testBooleanRequiredAndExcludedModifiers();
        testSoftDeleteAndCompaction();
        testDocumentReplacementUpdatesIndex();
        testSnippetHighlightingAndEdgeCases();
        testInvalidArgumentsThrow();

        System.out.printf(Locale.ROOT, "ALL %d TESTS PASSED%n", passed);
    }

    private static void testTokenizerNormalizationAndOffsets() {
        Tokenizer tokenizer = new Tokenizer();
        List<Tokenizer.Token> tokens = tokenizer.tokenize("The running servers stopped cleanly!");
        // "The" is a stopword; "running" -> "run", "servers" -> "server", "stopped" -> "stop", "cleanly" -> "clean"
        assertEquals(4, tokens.size(), "should drop stopword and stem remaining 4 words");
        assertEquals("run", tokens.get(0).term(), "running -> run");
        assertEquals(0, tokens.get(0).position(), "first active token has position 0");
        assertEquals(4, tokens.get(0).startOffset(), "offset should point to 'running' start");
        assertEquals(11, tokens.get(0).endOffset(), "offset should point to 'running' end");
        assertEquals("server", tokens.get(1).term(), "servers -> server");
        assertEquals("stop", tokens.get(2).term(), "stopped -> stop");
        assertEquals("clean", tokens.get(3).term(), "cleanly -> clean");
        pass("testTokenizerNormalizationAndOffsets");
    }

    private static void testExactBm25ScoreCalculation() {
        InvertedIndex index = new InvertedIndex(new Tokenizer(java.util.Set.of(), false));
        index.indexDocument("d1", "", "alpha beta");
        index.indexDocument("d2", "", "alpha alpha gamma delta");

        QueryEngine engine = new QueryEngine(index, new QueryEngine.BM25Config(1.5, 0.75));
        List<QueryEngine.SearchResult> results = engine.search("beta", 5);
        assertEquals(1, results.size(), "only d1 contains beta");

        // N = 2, df = 1 -> idf = ln(1 + (2 - 1 + 0.5) / (1 + 0.5)) = ln(2.0)
        // avgdl = (2 + 4) / 2 = 3.0; dl(d1) = 2; tf = 1
        // norm = 1 - 0.75 + 0.75 * (2 / 3) = 0.75
        // tfComp = (1 * 2.5) / (1 + 1.5 * 0.75) = 2.5 / 2.125
        double expectedIdf = Math.log(2.0);
        double expectedTf = 2.5 / (1.0 + 1.5 * 0.75);
        double expectedScore = expectedIdf * expectedTf;

        assertApproxEquals(expectedScore, results.get(0).score(), 1e-9, "BM25 score should match exact formula");
        assertEquals(1, results.get(0).explanations().size(), "single term explanation");
        assertApproxEquals(expectedIdf, results.get(0).explanations().get(0).idf(), 1e-9, "IDF matches");
        pass("testExactBm25ScoreCalculation");
    }

    private static void testLengthNormalizationRanksConciseMatchHigher() {
        InvertedIndex index = new InvertedIndex();
        index.indexDocument("short", "Raft", "Raft leader election");
        index.indexDocument("long", "Raft Notes",
                "Raft leader election requires timeouts heartbeats log entries terms snapshots network "
                        + "partitions quorum recovery state machine persistence");

        QueryEngine engine = new QueryEngine(index);
        List<QueryEngine.SearchResult> results = engine.search("raft", 5);
        assertEquals(2, results.size(), "both docs match raft");
        assertEquals("short", results.get(0).docId(), "shorter doc with equal TF must rank higher");
        assertTrue(results.get(0).score() > results.get(1).score(), "short score > long score");
        pass("testLengthNormalizationRanksConciseMatchHigher");
    }

    private static void testExactPhraseMatchingAndPositionOrdering() {
        InvertedIndex index = new InvertedIndex();
        index.indexDocument("adjacent", "Bloom", "Use a bloom filter for fast membership checks.");
        index.indexDocument("reversed", "Reverse", "A filter named bloom exists here.");
        index.indexDocument("split", "Split", "Bloom structures can filter keys.");

        QueryEngine engine = new QueryEngine(index);
        List<QueryEngine.SearchResult> results = engine.search("\"bloom filter\"", 5);
        assertEquals(1, results.size(), "only exact adjacent phrase in order should match");
        assertEquals("adjacent", results.get(0).docId(), "exact phrase docId");
        pass("testExactPhraseMatchingAndPositionOrdering");
    }

    private static void testBooleanRequiredAndExcludedModifiers() {
        InvertedIndex index = new InvertedIndex();
        index.indexDocument("d1", "Consistent Hash", "Consistent hashing distributes shards");
        index.indexDocument("d2", "Consistent Raft", "Consistent hashing paired with Raft");
        index.indexDocument("d3", "Hash Table", "Open addressing hash table");

        QueryEngine engine = new QueryEngine(index);
        List<QueryEngine.SearchResult> results = engine.search("+hash -raft", 5);
        assertEquals(2, results.size(), "d2 excluded by -raft; d1 and d3 remain");
        assertEquals("d1", results.get(0).docId(), "d1 has title+body hash match");
        assertEquals("d3", results.get(1).docId(), "d3 remains included");

        List<QueryEngine.SearchResult> reqBoth = engine.search("+consistent +shards", 5);
        assertEquals(1, reqBoth.size(), "only d1 contains both required terms");
        assertEquals("d1", reqBoth.get(0).docId(), "required intersection matches d1");
        pass("testBooleanRequiredAndExcludedModifiers");
    }

    private static void testSoftDeleteAndCompaction() {
        InvertedIndex index = new InvertedIndex();
        index.indexDocument("d1", "SSTable", "Immutable SSTable segments");
        index.indexDocument("d2", "MemTable", "Sorted memtable buffer");

        assertTrue(index.deleteDocument("d1"), "first delete returns true");
        assertTrue(!index.deleteDocument("d1"), "second delete returns false");
        assertEquals(1, index.getActiveDocumentCount(), "1 active doc after delete");
        assertEquals(1, index.stats().tombstonedDocuments(), "1 tombstone before compact");

        QueryEngine engine = new QueryEngine(index);
        assertEquals(0, engine.search("sstable", 5).size(), "deleted doc must not appear in search");

        int purged = index.compact();
        assertEquals(1, purged, "compact should purge 1 tombstoned document");
        assertEquals(0, index.stats().tombstonedDocuments(), "0 tombstones after compact");
        assertEquals(0, index.getPostings("sstabl").size(), "postings cleaned up");
        pass("testSoftDeleteAndCompaction");
    }

    private static void testDocumentReplacementUpdatesIndex() {
        InvertedIndex index = new InvertedIndex();
        index.indexDocument("d1", "Old Title", "legacy monolith architecture");
        index.indexDocument("d1", "New Title", "event driven microservices");

        QueryEngine engine = new QueryEngine(index);
        assertEquals(0, engine.search("monolith", 5).size(), "old terms removed on replacement");
        List<QueryEngine.SearchResult> hits = engine.search("microservices", 5);
        assertEquals(1, hits.size(), "new terms indexed on replacement");
        assertEquals("New Title", hits.get(0).title(), "title updated");
        pass("testDocumentReplacementUpdatesIndex");
    }

    private static void testSnippetHighlightingAndEdgeCases() {
        InvertedIndex index = new InvertedIndex();
        QueryEngine engine = new QueryEngine(index);
        assertEquals(0, engine.search("anything", 5).size(), "empty index returns empty results");
        assertEquals(0, engine.search("   ", 5).size(), "blank query returns empty results");

        index.indexDocument("d1", "Cache", "HTTP cache control headers avoid stale responses.");
        List<QueryEngine.SearchResult> hits = engine.search("cache", 5);
        assertEquals(1, hits.size(), "single hit returned");
        assertTrue(hits.get(0).snippet().contains("[Cache]") || hits.get(0).snippet().contains("[cache]"),
                "snippet should highlight matched term in brackets");
        assertEquals(0, engine.search("nonexistent", 5).size(), "unknown term returns empty list");
        pass("testSnippetHighlightingAndEdgeCases");
    }

    private static void testInvalidArgumentsThrow() {
        assertThrows(IllegalArgumentException.class, () -> new QueryEngine.BM25Config(-0.1, 0.75),
                "negative k1 should throw");
        assertThrows(IllegalArgumentException.class, () -> new QueryEngine.BM25Config(1.5, 1.2),
                "b > 1.0 should throw");
        InvertedIndex index = new InvertedIndex();
        QueryEngine engine = new QueryEngine(index);
        assertThrows(IllegalArgumentException.class, () -> engine.search("raft", 0),
                "topK <= 0 should throw");
        assertThrows(IllegalArgumentException.class, () -> index.indexDocument("   ", "t", "b"),
                "blank doc id should throw");
        pass("testInvalidArgumentsThrow");
    }

    private static void assertEquals(Object expected, Object actual, String message) {
        if (!java.util.Objects.equals(expected, actual)) {
            throw new AssertionError(message + " | expected=" + expected + ", actual=" + actual);
        }
    }

    private static void assertTrue(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }

    private static void assertApproxEquals(double expected, double actual, double epsilon, String message) {
        if (Math.abs(expected - actual) > epsilon) {
            throw new AssertionError(String.format(Locale.ROOT, "%s | expected=%.10f, actual=%.10f",
                    message, expected, actual));
        }
    }

    private static void assertThrows(Class<? extends Throwable> expectedType, Runnable action, String message) {
        try {
            action.run();
        } catch (Throwable t) {
            if (expectedType.isInstance(t)) {
                return;
            }
            throw new AssertionError(message + " | unexpected exception: " + t.getClass().getName());
        }
        throw new AssertionError(message + " | expected " + expectedType.getSimpleName() + " to be thrown");
    }

    private static void pass(String name) {
        passed++;
        System.out.println("PASS: " + name);
    }
}
