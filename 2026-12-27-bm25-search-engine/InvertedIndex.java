import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * In-memory positional inverted index with soft-delete tombstones and compaction.
 */
public final class InvertedIndex {

    /**
     * Indexed document metadata and original text.
     */
    public record Document(String id, String title, String body, int tokenCount) {}

    /**
     * Positional posting entry for a single document containing a term.
     */
    public record Posting(String docId, int termFrequency, int[] positions, int[] startOffsets, int[] endOffsets) {}

    /**
     * Summary telemetry describing the current state of the index.
     */
    public record IndexStats(
            int activeDocuments,
            int tombstonedDocuments,
            int uniqueTerms,
            long totalPostings,
            long totalTokens,
            double averageDocLength
    ) {}

    private static final class MutablePosting {
        final String docId;
        final List<Integer> positions = new ArrayList<>();
        final List<Integer> starts = new ArrayList<>();
        final List<Integer> ends = new ArrayList<>();

        MutablePosting(String docId) {
            this.docId = docId;
        }

        void addOccurrence(int pos, int start, int end) {
            positions.add(pos);
            starts.add(start);
            ends.add(end);
        }

        Posting freeze() {
            return new Posting(
                    docId,
                    positions.size(),
                    positions.stream().mapToInt(Integer::intValue).toArray(),
                    starts.stream().mapToInt(Integer::intValue).toArray(),
                    ends.stream().mapToInt(Integer::intValue).toArray()
            );
        }
    }

    private final Tokenizer tokenizer;
    private final Map<String, Document> documents = new LinkedHashMap<>();
    private final Set<String> tombstones = new HashSet<>();
    private final Map<String, Map<String, Posting>> postingsByTerm = new HashMap<>();
    private long activeTokenTotal = 0L;

    public InvertedIndex() {
        this(new Tokenizer());
    }

    public InvertedIndex(Tokenizer tokenizer) {
        this.tokenizer = Objects.requireNonNull(tokenizer, "tokenizer must not be null");
    }

    public Tokenizer getTokenizer() {
        return tokenizer;
    }

    /**
     * Adds or replaces a document in the index.
     */
    public void indexDocument(String id, String title, String body) {
        Objects.requireNonNull(id, "id must not be null");
        if (id.isBlank()) {
            throw new IllegalArgumentException("Document id must not be blank");
        }
        String safeTitle = title == null ? "" : title;
        String safeBody = body == null ? "" : body;

        if (documents.containsKey(id)) {
            deleteDocument(id);
            compact();
        }
        tombstones.remove(id);

        String combined = safeTitle.isEmpty() ? safeBody : safeTitle + "\n" + safeBody;
        List<Tokenizer.Token> tokens = tokenizer.tokenize(combined);
        Map<String, MutablePosting> docPostings = new HashMap<>();
        for (Tokenizer.Token token : tokens) {
            docPostings
                    .computeIfAbsent(token.term(), ignored -> new MutablePosting(id))
                    .addOccurrence(token.position(), token.startOffset(), token.endOffset());
        }

        for (Map.Entry<String, MutablePosting> entry : docPostings.entrySet()) {
            postingsByTerm
                    .computeIfAbsent(entry.getKey(), ignored -> new LinkedHashMap<>())
                    .put(id, entry.getValue().freeze());
        }

        documents.put(id, new Document(id, safeTitle, safeBody, tokens.size()));
        activeTokenTotal += tokens.size();
    }

    /**
     * Marks a document as deleted (tombstoned). Returns true if the document was active.
     */
    public boolean deleteDocument(String id) {
        Document existing = documents.get(id);
        if (existing == null || tombstones.contains(id)) {
            return false;
        }
        tombstones.add(id);
        activeTokenTotal -= existing.tokenCount();
        return true;
    }

    /**
     * Purges all tombstoned documents and empty posting lists from memory.
     *
     * @return number of purged documents
     */
    public int compact() {
        if (tombstones.isEmpty()) {
            return 0;
        }
        int removed = tombstones.size();
        for (String id : tombstones) {
            documents.remove(id);
        }
        postingsByTerm.entrySet().removeIf(entry -> {
            Map<String, Posting> termPostings = entry.getValue();
            for (String id : tombstones) {
                termPostings.remove(id);
            }
            return termPostings.isEmpty();
        });
        tombstones.clear();
        return removed;
    }

    public Document getDocument(String id) {
        if (tombstones.contains(id)) {
            return null;
        }
        return documents.get(id);
    }

    public boolean containsActiveDocument(String id) {
        return documents.containsKey(id) && !tombstones.contains(id);
    }

    public int getActiveDocumentCount() {
        return documents.size() - tombstones.size();
    }

    public double getAverageDocumentLength() {
        int active = getActiveDocumentCount();
        return active == 0 ? 0.0 : (double) activeTokenTotal / active;
    }

    /**
     * Returns all active postings for a normalized term.
     */
    public List<Posting> getPostings(String normalizedTerm) {
        Map<String, Posting> map = postingsByTerm.get(normalizedTerm);
        if (map == null || map.isEmpty()) {
            return List.of();
        }
        List<Posting> active = new ArrayList<>(map.size());
        for (Posting p : map.values()) {
            if (!tombstones.contains(p.docId())) {
                active.add(p);
            }
        }
        return Collections.unmodifiableList(active);
    }

    /**
     * Returns a specific active posting for (term, docId), or null if absent.
     */
    public Posting getPosting(String normalizedTerm, String docId) {
        if (tombstones.contains(docId)) {
            return null;
        }
        Map<String, Posting> map = postingsByTerm.get(normalizedTerm);
        return map == null ? null : map.get(docId);
    }

    public Set<String> getActiveDocumentIds() {
        Set<String> ids = new HashSet<>();
        for (String id : documents.keySet()) {
            if (!tombstones.contains(id)) {
                ids.add(id);
            }
        }
        return Collections.unmodifiableSet(ids);
    }

    public IndexStats stats() {
        int activeDocs = getActiveDocumentCount();
        int activeTerms = 0;
        long totalPostings = 0L;
        for (Map<String, Posting> termMap : postingsByTerm.values()) {
            int countForTerm = 0;
            for (String docId : termMap.keySet()) {
                if (!tombstones.contains(docId)) {
                    countForTerm++;
                }
            }
            if (countForTerm > 0) {
                activeTerms++;
                totalPostings += countForTerm;
            }
        }
        return new IndexStats(
                activeDocs,
                tombstones.size(),
                activeTerms,
                totalPostings,
                activeTokenTotal,
                getAverageDocumentLength()
        );
    }
}
