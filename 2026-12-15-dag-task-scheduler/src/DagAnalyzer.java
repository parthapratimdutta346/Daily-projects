package dagscheduler;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Deque;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.PriorityQueue;

/**
 * Validates a task DAG, detects cycles with exact cycle paths, computes parallel execution waves,
 * and runs Critical Path Method (CPM) scheduling analysis.
 */
public final class DagAnalyzer {

    public record TaskMetrics(
        String id,
        int duration,
        int wave,
        int earliestStart,
        int earliestFinish,
        int latestStart,
        int latestFinish,
        int slack,
        boolean critical
    ) {
    }

    public record AnalysisResult(
        Map<String, TaskSpec> tasksById,
        Map<String, List<String>> dependentsById,
        List<String> topologicalOrder,
        List<List<String>> waves,
        Map<String, TaskMetrics> metrics,
        List<String> criticalPath,
        int makespan,
        int totalWorkDuration
    ) {
    }

    private enum VisitState {
        UNVISITED,
        VISITING,
        VISITED
    }

    private DagAnalyzer() {
    }

    public static AnalysisResult analyze(List<TaskSpec> specs) {
        if (specs == null || specs.isEmpty()) {
            throw new IllegalArgumentException("Cannot analyze an empty task list.");
        }

        Map<String, TaskSpec> tasksById = new LinkedHashMap<>();
        for (TaskSpec spec : specs) {
            if (tasksById.put(spec.id(), spec) != null) {
                throw new IllegalArgumentException("Duplicate task id: '" + spec.id() + "'.");
            }
        }

        Map<String, List<String>> dependentsById = buildDependentsMap(tasksById);
        detectCycles(tasksById, dependentsById);

        List<String> topoOrder = topologicalSort(tasksById, dependentsById);
        Map<String, Integer> waveById = computeWaves(topoOrder, tasksById);
        List<List<String>> waves = groupByWave(topoOrder, waveById);

        Map<String, Integer> earliestStart = new HashMap<>();
        Map<String, Integer> earliestFinish = new HashMap<>();
        int makespan = 0;
        int totalWorkDuration = 0;

        for (String id : topoOrder) {
            TaskSpec spec = tasksById.get(id);
            int es = 0;
            for (String dep : spec.dependencies()) {
                es = Math.max(es, earliestFinish.get(dep));
            }
            int ef = es + spec.duration();
            earliestStart.put(id, es);
            earliestFinish.put(id, ef);
            makespan = Math.max(makespan, ef);
            totalWorkDuration += spec.duration();
        }

        Map<String, Integer> latestStart = new HashMap<>();
        Map<String, Integer> latestFinish = new HashMap<>();
        for (int i = topoOrder.size() - 1; i >= 0; i--) {
            String id = topoOrder.get(i);
            TaskSpec spec = tasksById.get(id);
            List<String> dependents = dependentsById.get(id);
            int lf = makespan;
            if (!dependents.isEmpty()) {
                lf = Integer.MAX_VALUE;
                for (String dep : dependents) {
                    lf = Math.min(lf, latestStart.get(dep));
                }
            }
            int ls = lf - spec.duration();
            latestFinish.put(id, lf);
            latestStart.put(id, ls);
        }

        Map<String, TaskMetrics> metrics = new LinkedHashMap<>();
        for (String id : topoOrder) {
            TaskSpec spec = tasksById.get(id);
            int es = earliestStart.get(id);
            int ef = earliestFinish.get(id);
            int ls = latestStart.get(id);
            int lf = latestFinish.get(id);
            int slack = ls - es;
            metrics.put(id, new TaskMetrics(
                id,
                spec.duration(),
                waveById.get(id),
                es,
                ef,
                ls,
                lf,
                slack,
                slack == 0
            ));
        }

        List<String> criticalPath = extractCriticalPath(topoOrder, dependentsById, metrics, makespan);

        return new AnalysisResult(
            Collections.unmodifiableMap(tasksById),
            unmodifiableDependents(dependentsById),
            List.copyOf(topoOrder),
            waves,
            Collections.unmodifiableMap(metrics),
            criticalPath,
            makespan,
            totalWorkDuration
        );
    }

    private static Map<String, List<String>> buildDependentsMap(Map<String, TaskSpec> tasksById) {
        Map<String, List<String>> dependents = new LinkedHashMap<>();
        for (String id : tasksById.keySet()) {
            dependents.put(id, new ArrayList<>());
        }
        for (TaskSpec spec : tasksById.values()) {
            for (String dep : spec.dependencies()) {
                if (!tasksById.containsKey(dep)) {
                    throw new IllegalArgumentException(
                        "Task '" + spec.id() + "' depends on unknown task '" + dep + "'."
                    );
                }
                if (dep.equals(spec.id())) {
                    throw new IllegalArgumentException(
                        "Dependency cycle detected: " + spec.id() + " -> " + spec.id()
                    );
                }
                dependents.get(dep).add(spec.id());
            }
        }
        for (List<String> list : dependents.values()) {
            Collections.sort(list);
        }
        return dependents;
    }

    private static Map<String, List<String>> unmodifiableDependents(Map<String, List<String>> dependentsById) {
        Map<String, List<String>> copy = new LinkedHashMap<>();
        for (Map.Entry<String, List<String>> entry : dependentsById.entrySet()) {
            copy.put(entry.getKey(), List.copyOf(entry.getValue()));
        }
        return Collections.unmodifiableMap(copy);
    }

    private static void detectCycles(
        Map<String, TaskSpec> tasksById,
        Map<String, List<String>> dependentsById
    ) {
        Map<String, VisitState> state = new HashMap<>();
        for (String id : tasksById.keySet()) {
            state.put(id, VisitState.UNVISITED);
        }
        Deque<String> stack = new ArrayDeque<>();
        for (String id : tasksById.keySet()) {
            if (state.get(id) == VisitState.UNVISITED) {
                dfsCycle(id, dependentsById, state, stack);
            }
        }
    }

    private static void dfsCycle(
        String node,
        Map<String, List<String>> dependentsById,
        Map<String, VisitState> state,
        Deque<String> stack
    ) {
        state.put(node, VisitState.VISITING);
        stack.addLast(node);

        for (String next : dependentsById.get(node)) {
            VisitState nextState = state.get(next);
            if (nextState == VisitState.VISITING) {
                List<String> cycle = new ArrayList<>();
                boolean capture = false;
                for (String item : stack) {
                    if (item.equals(next)) {
                        capture = true;
                    }
                    if (capture) {
                        cycle.add(item);
                    }
                }
                cycle.add(next);
                throw new IllegalArgumentException(
                    "Dependency cycle detected: " + String.join(" -> ", cycle)
                );
            }
            if (nextState == VisitState.UNVISITED) {
                dfsCycle(next, dependentsById, state, stack);
            }
        }

        stack.removeLast();
        state.put(node, VisitState.VISITED);
    }

    private static List<String> topologicalSort(
        Map<String, TaskSpec> tasksById,
        Map<String, List<String>> dependentsById
    ) {
        Map<String, Integer> inDegree = new HashMap<>();
        PriorityQueue<String> ready = new PriorityQueue<>();

        for (TaskSpec spec : tasksById.values()) {
            int deg = spec.dependencies().size();
            inDegree.put(spec.id(), deg);
            if (deg == 0) {
                ready.add(spec.id());
            }
        }

        List<String> order = new ArrayList<>(tasksById.size());
        while (!ready.isEmpty()) {
            String current = ready.poll();
            order.add(current);
            for (String dependent : dependentsById.get(current)) {
                int remaining = inDegree.get(dependent) - 1;
                inDegree.put(dependent, remaining);
                if (remaining == 0) {
                    ready.add(dependent);
                }
            }
        }
        return order;
    }

    private static Map<String, Integer> computeWaves(
        List<String> topoOrder,
        Map<String, TaskSpec> tasksById
    ) {
        Map<String, Integer> waveById = new HashMap<>();
        for (String id : topoOrder) {
            int wave = 0;
            for (String dep : tasksById.get(id).dependencies()) {
                wave = Math.max(wave, waveById.get(dep) + 1);
            }
            waveById.put(id, wave);
        }
        return waveById;
    }

    private static List<List<String>> groupByWave(
        List<String> topoOrder,
        Map<String, Integer> waveById
    ) {
        int maxWave = 0;
        for (int w : waveById.values()) {
            maxWave = Math.max(maxWave, w);
        }
        List<List<String>> waves = new ArrayList<>(maxWave + 1);
        for (int i = 0; i <= maxWave; i++) {
            waves.add(new ArrayList<>());
        }
        for (String id : topoOrder) {
            waves.get(waveById.get(id)).add(id);
        }
        List<List<String>> result = new ArrayList<>(waves.size());
        for (List<String> wave : waves) {
            wave.sort(Comparator.naturalOrder());
            result.add(List.copyOf(wave));
        }
        return List.copyOf(result);
    }

    private static List<String> extractCriticalPath(
        List<String> topoOrder,
        Map<String, List<String>> dependentsById,
        Map<String, TaskMetrics> metrics,
        int makespan
    ) {
        String current = null;
        for (String id : topoOrder) {
            TaskMetrics m = metrics.get(id);
            if (m.critical() && m.earliestStart() == 0) {
                current = id;
                break;
            }
        }
        if (current == null) {
            return List.of();
        }

        List<String> path = new ArrayList<>();
        while (current != null) {
            path.add(current);
            TaskMetrics curMetrics = metrics.get(current);
            if (curMetrics.earliestFinish() == makespan && dependentsById.get(current).isEmpty()) {
                break;
            }
            String nextCritical = null;
            for (String dep : dependentsById.get(current)) {
                TaskMetrics depMetrics = metrics.get(dep);
                if (depMetrics.critical() && depMetrics.earliestStart() == curMetrics.earliestFinish()) {
                    nextCritical = dep;
                    break;
                }
            }
            current = nextCritical;
        }
        return List.copyOf(path);
    }
}
