import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Okapi BM25 query parser and scoring engine supporting multi-term queries,
 * exact quoted phrase matching, boolean +required / -excluded modifiers,
 * score explanations, and contextual snippet highlighting.
 */
public final class QueryEngine {

    /**
     * Okapi BM25 tuning parameters.
     *
     * @param k1 controls term-frequency saturation (typically 1.2 - 2.0)
     * @param b  controls document-length normalization in [0.0, 1.0] (typically 0.75)
     */
    public record BM25Config(double k1, double b) {
        public BM25Config {
            if (k1 < 0.0) {
                throw new IllegalArgumentException("k1 must be >= 0.0");
            }
            if (b < 0.0 || b > 1.0) {
                throw new IllegalArgumentException("b must be in [0.0, 1.0]");
            }
        }

        public static BM25Config defaults() {
            return new BM25Config(1.5, 0.75);
        }
    }

    /**
     * Parsed representation of a search query.
     */
    public record ParsedQuery(
            List<String> optionalTerms,
            List<String> requiredTerms,
            List<String> excludedTerms,
            List<List<String>> requiredPhrases
    ) {
        public Set<String> allPositiveTerms() {
            Set<String> all = new LinkedHashSet<>(optionalTerms);
            all.addAll(requiredTerms);
            for (List<String> phrase : requiredPhrases) {
                all.addAll(phrase);
            }
            return all;
        }
    }

    /**
     * Per-term BM25 contribution for score explainability.
     */
    public record TermExplanation(
            String term,
            int docFreq,
            int termFreq,
            double idf,
            double tfComponent,
            double score
    ) {}

    /**
     * Ranked search hit with total BM25 score, snippet, and per-term breakdown.
     */
    public record SearchResult(
            String docId,
            String title,
            double score,
            String snippet,
            List<TermExplanation> explanations
    ) {}

    private final InvertedIndex index;
    private final BM25Config config;

    public QueryEngine(InvertedIndex index) {
        this(index, BM25Config.defaults());
    }

    public QueryEngine(InvertedIndex index, BM25Config config) {
        this.index = Objects.requireNonNull(index, "index must not be null");
        this.config = Objects.requireNonNull(config, "config must not be null");
    }

    /**
     * Parses queries supporting:
     * - `"exact phrase"` (quoted phrases must appear with consecutive token positions)
     * - `+term` (required term)
     * - `-term` (excluded term)
     * - `term` (optional BM25-scored term)
     */
    public ParsedQuery parseQuery(String rawQuery) {
        if (rawQuery == null || rawQuery.isBlank()) {
            return new ParsedQuery(List.of(), List.of(), List.of(), List.of());
        }

        Tokenizer tokenizer = index.getTokenizer();
        List<String> optional = new ArrayList<>();
        List<String> required = new ArrayList<>();
        List<String> excluded = new ArrayList<>();
        List<List<String>> phrases = new ArrayList<>();

        int i = 0;
        int n = rawQuery.length();
        while (i < n) {
            while (i < n && Character.isWhitespace(rawQuery.charAt(i))) {
                i++;
            }
            if (i >= n) {
                break;
            }

            char ch = rawQuery.charAt(i);
            if (ch == '"') {
                int close = rawQuery.indexOf('"', i + 1);
                String phraseText = close < 0
                        ? rawQuery.substring(i + 1)
                        : rawQuery.substring(i + 1, close);
                List<String> phraseTerms = extractTerms(tokenizer, phraseText);
                if (!phraseTerms.isEmpty()) {
                    phrases.add(phraseTerms);
                }
                i = close < 0 ? n : close + 1;
                continue;
            }

            int start = i;
            while (i < n && !Character.isWhitespace(rawQuery.charAt(i))) {
                i++;
            }
            String chunk = rawQuery.substring(start, i);
            if (chunk.startsWith("+") && chunk.length() > 1) {
                required.addAll(extractTerms(tokenizer, chunk.substring(1)));
            } else if (chunk.startsWith("-") && chunk.length() > 1) {
                excluded.addAll(extractTerms(tokenizer, chunk.substring(1)));
            } else if (!chunk.equalsIgnoreCase("AND") && !chunk.equalsIgnoreCase("OR")) {
                optional.addAll(extractTerms(tokenizer, chunk));
            }
        }

        return new ParsedQuery(
                List.copyOf(optional),
                List.copyOf(required),
                List.copyOf(excluded),
                List.copyOf(phrases)
        );
    }

    private static List<String> extractTerms(Tokenizer tokenizer, String text) {
        return tokenizer.tokenize(text).stream()
                .map(Tokenizer.Token::term)
                .toList();
    }

    /**
     * Executes a search query and returns up to {@code topK} results sorted by descending BM25 score.
     */
    public List<SearchResult> search(String rawQuery, int topK) {
        if (topK <= 0) {
            throw new IllegalArgumentException("topK must be > 0");
        }
        ParsedQuery parsed = parseQuery(rawQuery);
        Set<String> positiveTerms = parsed.allPositiveTerms();
        if (positiveTerms.isEmpty() || index.getActiveDocumentCount() == 0) {
            return List.of();
        }

        Set<String> candidates = collectCandidates(parsed, positiveTerms);
        if (candidates.isEmpty()) {
            return List.of();
        }

        int totalDocs = index.getActiveDocumentCount();
        double avgdl = Math.max(index.getAverageDocumentLength(), 1e-9);
        List<SearchResult> results = new ArrayList<>(candidates.size());

        for (String docId : candidates) {
            InvertedIndex.Document doc = index.getDocument(docId);
            if (doc == null) {
                continue;
            }
            double totalScore = 0.0;
            List<TermExplanation> explanations = new ArrayList<>();

            for (String term : positiveTerms) {
                List<InvertedIndex.Posting> termPostings = index.getPostings(term);
                InvertedIndex.Posting docPosting = index.getPosting(term, docId);
                if (docPosting == null) {
                    continue;
                }
                int df = termPostings.size();
                int tf = docPosting.termFrequency();
                double idf = computeIdf(totalDocs, df);
                double tfComponent = computeTfComponent(tf, doc.tokenCount(), avgdl);
                double termScore = idf * tfComponent;
                totalScore += termScore;
                explanations.add(new TermExplanation(term, df, tf, idf, tfComponent, termScore));
            }

            if (totalScore > 0.0 || !parsed.requiredTerms().isEmpty() || !parsed.requiredPhrases().isEmpty()) {
                explanations.sort(Comparator.comparingDouble(TermExplanation::score).reversed());
                String snippet = buildSnippet(doc, positiveTerms);
                results.add(new SearchResult(docId, doc.title(), totalScore, snippet, List.copyOf(explanations)));
            }
        }

        results.sort(Comparator
                .comparingDouble(SearchResult::score).reversed()
                .thenComparing(SearchResult::docId));

        return results.size() > topK ? results.subList(0, topK) : results;
    }

    /**
     * Okapi BM25 Robertson-Sparck Jones IDF with Lucene-style non-negative smoothing:
     * ln(1 + (N - df + 0.5) / (df + 0.5)).
     */
    double computeIdf(int totalDocs, int docFreq) {
        return Math.log(1.0 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
    }

    double computeTfComponent(int tf, int docLength, double avgDocLength) {
        double k1 = config.k1();
        double b = config.b();
        double norm = 1.0 - b + b * (docLength / avgDocLength);
        return (tf * (k1 + 1.0)) / (tf + k1 * norm);
    }

    private Set<String> collectCandidates(ParsedQuery parsed, Set<String> positiveTerms) {
        Set<String> candidates = new HashSet<>();
        for (String term : positiveTerms) {
            for (InvertedIndex.Posting p : index.getPostings(term)) {
                candidates.add(p.docId());
            }
        }

        for (String req : parsed.requiredTerms()) {
            Set<String> reqDocs = new HashSet<>();
            for (InvertedIndex.Posting p : index.getPostings(req)) {
                reqDocs.add(p.docId());
            }
            candidates.retainAll(reqDocs);
        }

        for (String excl : parsed.excludedTerms()) {
            for (InvertedIndex.Posting p : index.getPostings(excl)) {
                candidates.remove(p.docId());
            }
        }

        for (List<String> phrase : parsed.requiredPhrases()) {
            candidates.removeIf(docId -> !matchesExactPhrase(docId, phrase));
        }

        return candidates;
    }

    private boolean matchesExactPhrase(String docId, List<String> phrase) {
        if (phrase.isEmpty()) {
            return true;
        }
        InvertedIndex.Posting first = index.getPosting(phrase.get(0), docId);
        if (first == null) {
            return false;
        }
        if (phrase.size() == 1) {
            return true;
        }

        Map<Integer, Set<Integer>> positionSets = new HashMap<>();
        for (int offset = 1; offset < phrase.size(); offset++) {
            InvertedIndex.Posting p = index.getPosting(phrase.get(offset), docId);
            if (p == null) {
                return false;
            }
            Set<Integer> posSet = new HashSet<>(p.positions().length * 2);
            for (int pos : p.positions()) {
                posSet.add(pos);
            }
            positionSets.put(offset, posSet);
        }

        for (int startPos : first.positions()) {
            boolean allMatched = true;
            for (int offset = 1; offset < phrase.size(); offset++) {
                if (!positionSets.get(offset).contains(startPos + offset)) {
                    allMatched = false;
                    break;
                }
            }
            if (allMatched) {
                return true;
            }
        }
        return false;
    }

    private String buildSnippet(InvertedIndex.Document doc, Set<String> positiveTerms) {
        String combined = doc.title().isEmpty() ? doc.body() : doc.title() + "\n" + doc.body();
        if (combined.isEmpty()) {
            return "";
        }

        List<int[]> matchSpans = new ArrayList<>();
        for (String term : positiveTerms) {
            InvertedIndex.Posting p = index.getPosting(term, doc.id());
            if (p != null) {
                for (int i = 0; i < p.startOffsets().length; i++) {
                    matchSpans.add(new int[]{p.startOffsets()[i], p.endOffsets()[i]});
                }
            }
        }

        if (matchSpans.isEmpty()) {
            int end = Math.min(combined.length(), 140);
            return combined.substring(0, end).replace('\n', ' ') + (end < combined.length() ? "..." : "");
        }

        matchSpans.sort(Comparator.comparingInt(a -> a[0]));
        int anchorStart = matchSpans.get(0)[0];
        int windowStart = Math.max(0, anchorStart - 45);
        int windowEnd = Math.min(combined.length(), windowStart + 150);

        StringBuilder sb = new StringBuilder();
        if (windowStart > 0) {
            sb.append("...");
        }

        int cursor = windowStart;
        for (int[] span : matchSpans) {
            int s = span[0];
            int e = span[1];
            if (e <= cursor) {
                continue;
            }
            if (s >= windowEnd) {
                break;
            }
            int clampedStart = Math.max(s, cursor);
            int clampedEnd = Math.min(e, windowEnd);
            if (clampedStart > cursor) {
                sb.append(combined, cursor, clampedStart);
            }
            sb.append('[').append(combined, clampedStart, clampedEnd).append(']');
            cursor = clampedEnd;
        }
        if (cursor < windowEnd) {
            sb.append(combined, cursor, windowEnd);
        }
        if (windowEnd < combined.length()) {
            sb.append("...");
        }
        return sb.toString().replace('\n', ' ');
    }
}
