package dagscheduler;

import java.util.List;

/**
 * Immutable definition of a schedulable task in a directed acyclic graph (DAG).
 */
public record TaskSpec(String id, int duration, List<String> dependencies) {
    public TaskSpec {
        if (id == null || id.isBlank()) {
            throw new IllegalArgumentException("Task id must not be blank.");
        }
        if (duration < 0) {
            throw new IllegalArgumentException("Task duration must be >= 0 for task '" + id + "'.");
        }
        dependencies = dependencies == null ? List.of() : List.copyOf(dependencies);
    }
}
