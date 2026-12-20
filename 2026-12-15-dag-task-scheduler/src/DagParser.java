package dagscheduler;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Parses declarative .dag task definitions into {@link TaskSpec} instances.
 *
 * <p>Supported syntax per non-empty, non-comment line:
 * {@code task <id> <duration>[s] [after <dep1>, <dep2>, ...]}
 */
public final class DagParser {

    private DagParser() {
    }

    public static List<TaskSpec> parseFile(Path path) throws IOException {
        String content = Files.readString(path, StandardCharsets.UTF_8);
        return parse(content);
    }

    public static List<TaskSpec> parse(String content) {
        if (content == null) {
            throw new IllegalArgumentException("DAG input must not be null.");
        }

        List<TaskSpec> specs = new ArrayList<>();
        Set<String> seenIds = new HashSet<>();
        String[] lines = content.split("\\R");

        for (int i = 0; i < lines.length; i++) {
            int lineNumber = i + 1;
            String line = stripComment(lines[i]).trim();
            if (line.isEmpty()) {
                continue;
            }
            TaskSpec spec = parseLine(line, lineNumber);
            if (!seenIds.add(spec.id())) {
                throw new IllegalArgumentException(
                    "Line " + lineNumber + ": duplicate task id '" + spec.id() + "'."
                );
            }
            specs.add(spec);
        }

        if (specs.isEmpty()) {
            throw new IllegalArgumentException("DAG contains no task definitions.");
        }
        return List.copyOf(specs);
    }

    private static String stripComment(String line) {
        int commentIdx = line.indexOf('#');
        return commentIdx >= 0 ? line.substring(0, commentIdx) : line;
    }

    private static TaskSpec parseLine(String line, int lineNumber) {
        String[] afterSplit = line.split("\\s+after\\s+", 2);
        String head = afterSplit[0].trim();
        String[] tokens = head.split("\\s+");

        if (tokens.length != 3 || !"task".equals(tokens[0])) {
            throw new IllegalArgumentException(
                "Line " + lineNumber + ": expected 'task <id> <duration>[s] [after <deps>]', got '" + line + "'."
            );
        }

        String id = tokens[1];
        if (!id.matches("[A-Za-z0-9._-]+")) {
            throw new IllegalArgumentException(
                "Line " + lineNumber + ": invalid task id '" + id + "'. Use letters, digits, '.', '_' or '-'."
            );
        }

        int duration = parseDuration(tokens[2], lineNumber, id);
        List<String> dependencies = afterSplit.length == 2
            ? parseDependencies(afterSplit[1], lineNumber)
            : List.of();

        return new TaskSpec(id, duration, dependencies);
    }

    private static int parseDuration(String token, int lineNumber, String taskId) {
        String normalized = token.endsWith("s") ? token.substring(0, token.length() - 1) : token;
        try {
            int value = Integer.parseInt(normalized);
            if (value < 0) {
                throw new IllegalArgumentException(
                    "Line " + lineNumber + ": negative duration for task '" + taskId + "'."
                );
            }
            return value;
        } catch (NumberFormatException ex) {
            throw new IllegalArgumentException(
                "Line " + lineNumber + ": invalid duration '" + token + "' for task '" + taskId + "'."
            );
        }
    }

    private static List<String> parseDependencies(String rawDeps, int lineNumber) {
        String trimmed = rawDeps.trim();
        if (trimmed.isEmpty()) {
            throw new IllegalArgumentException("Line " + lineNumber + ": 'after' clause cannot be empty.");
        }
        Set<String> deps = new LinkedHashSet<>();
        for (String part : trimmed.split(",")) {
            String dep = part.trim();
            if (dep.isEmpty()) {
                throw new IllegalArgumentException("Line " + lineNumber + ": empty dependency in 'after' list.");
            }
            deps.add(dep);
        }
        return List.copyOf(deps);
    }

    public static String defaultSampleContent() {
        return """
            # Sample CI/CD Release Pipeline
            task fetch-deps      4
            task lint            3  after fetch-deps
            task build-core      8  after fetch-deps
            task build-api       6  after build-core
            task build-web       9  after build-core
            task unit-tests      5  after build-api, lint
            task e2e-tests       7  after build-web, build-api
            task security-audit  4  after build-api, build-web
            task package-release 3  after unit-tests, e2e-tests, security-audit
            task deploy-staging  4  after package-release
            """;
    }
}
