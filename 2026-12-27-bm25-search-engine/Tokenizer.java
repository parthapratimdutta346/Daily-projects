import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Deterministic text tokenizer with stopword filtering, lightweight suffix stemming,
 * and character offset tracking for positional indexing and snippet highlighting.
 */
public final class Tokenizer {

    private static final Set<String> DEFAULT_STOPWORDS = Set.of(
            "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from",
            "has", "have", "he", "in", "is", "it", "its", "of", "on", "or", "that",
            "the", "to", "was", "were", "will", "with", "this", "these", "those"
    );

    private final Set<String> stopwords;
    private final boolean stemEnabled;

    /**
     * A single indexed token with its normalized term, sequential token position,
     * and original character span [startOffset, endOffset).
     */
    public record Token(String term, int position, int startOffset, int endOffset) {}

    public Tokenizer() {
        this(DEFAULT_STOPWORDS, true);
    }

    public Tokenizer(Set<String> stopwords, boolean stemEnabled) {
        this.stopwords = Set.copyOf(stopwords);
        this.stemEnabled = stemEnabled;
    }

    /**
     * Tokenizes input text into normalized, stopword-filtered, optionally stemmed tokens.
     */
    public List<Token> tokenize(String text) {
        if (text == null || text.isEmpty()) {
            return List.of();
        }
        List<Token> tokens = new ArrayList<>();
        int length = text.length();
        int i = 0;
        int position = 0;

        while (i < length) {
            while (i < length && !isWordChar(text.charAt(i))) {
                i++;
            }
            if (i >= length) {
                break;
            }
            int start = i;
            while (i < length && isWordChar(text.charAt(i))) {
                i++;
            }
            int end = i;
            String raw = text.substring(start, end).toLowerCase(Locale.ROOT);
            if (stopwords.contains(raw)) {
                continue;
            }
            String normalized = stemEnabled ? stem(raw) : raw;
            if (!normalized.isEmpty()) {
                tokens.add(new Token(normalized, position++, start, end));
            }
        }
        return tokens;
    }

    private static boolean isWordChar(char c) {
        return Character.isLetterOrDigit(c) || c == '_';
    }

    /**
     * Lightweight deterministic English suffix stemmer suitable for search indexing.
     */
    static String stem(String word) {
        if (word.length() <= 3) {
            return word;
        }
        if (word.endsWith("ies") && word.length() > 4) {
            return word.substring(0, word.length() - 3) + "y";
        }
        if (word.endsWith("sses")) {
            return word.substring(0, word.length() - 2);
        }
        if (word.endsWith("ing") && word.length() > 5) {
            String base = word.substring(0, word.length() - 3);
            if (endsWithDoubleConsonant(base)) {
                return base.substring(0, base.length() - 1);
            }
            return base;
        }
        if (word.endsWith("ed") && word.length() > 4) {
            String base = word.substring(0, word.length() - 2);
            if (endsWithDoubleConsonant(base)) {
                return base.substring(0, base.length() - 1);
            }
            return base;
        }
        if (word.endsWith("ly") && word.length() > 4) {
            return word.substring(0, word.length() - 2);
        }
        if (word.endsWith("s") && !word.endsWith("ss") && word.length() > 3) {
            return word.substring(0, word.length() - 1);
        }
        return word;
    }

    private static boolean endsWithDoubleConsonant(String s) {
        int len = s.length();
        if (len < 2) {
            return false;
        }
        char last = s.charAt(len - 1);
        char prev = s.charAt(len - 2);
        return last == prev && "aeiou".indexOf(last) < 0;
    }
}
