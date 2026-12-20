package dagscheduler;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.PriorityQueue;

/**
 * Simulates executing a validated task DAG across a fixed pool of N workers using
 * slack-first (criticality-aware) priority scheduling.
 */
public final class WorkerSimulator {

    public record ScheduledExecution(
        String taskId,
        int workerId,
        int startTime,
        int endTime,
        int duration,
        boolean critical
    ) {
    }

    public record SimulationResult(
        int workers,
        int totalTime,
        int sequentialTime,
        double speedup,
        double utilizationPercent,
        List<ScheduledExecution> executions
    ) {
    }

    private record RunningTask(String taskId, int workerId, int startTime, int endTime) {
    }

    private WorkerSimulator() {
    }

    public static SimulationResult simulate(DagAnalyzer.AnalysisResult analysis, int workers) {
        if (workers < 1) {
            throw new IllegalArgumentException("Worker count must be >= 1, got " + workers + ".");
        }

        Map<String, Integer> remainingDeps = new HashMap<>();
        Comparator<String> readyPriority = Comparator
            .<String>comparingInt(id -> analysis.metrics().get(id).slack())
            .thenComparing(Comparator.<String>comparingInt(id -> analysis.tasksById().get(id).duration()).reversed())
            .thenComparing(Comparator.naturalOrder());

        PriorityQueue<String> readyQueue = new PriorityQueue<>(readyPriority);
        for (TaskSpec spec : analysis.tasksById().values()) {
            int depCount = spec.dependencies().size();
            remainingDeps.put(spec.id(), depCount);
            if (depCount == 0) {
                readyQueue.add(spec.id());
            }
        }

        PriorityQueue<Integer> idleWorkers = new PriorityQueue<>();
        for (int w = 1; w <= workers; w++) {
            idleWorkers.add(w);
        }

        PriorityQueue<RunningTask> running = new PriorityQueue<>(
            Comparator.comparingInt(RunningTask::endTime)
                .thenComparingInt(RunningTask::workerId)
        );

        List<ScheduledExecution> executions = new ArrayList<>(analysis.tasksById().size());
        int currentTime = 0;
        int maxFinishTime = 0;

        while (executions.size() < analysis.tasksById().size()) {
            while (!readyQueue.isEmpty() && !idleWorkers.isEmpty()) {
                String taskId = readyQueue.poll();
                int workerId = idleWorkers.poll();
                int duration = analysis.tasksById().get(taskId).duration();
                int endTime = currentTime + duration;
                maxFinishTime = Math.max(maxFinishTime, endTime);

                if (duration == 0) {
                    executions.add(new ScheduledExecution(
                        taskId,
                        workerId,
                        currentTime,
                        endTime,
                        0,
                        analysis.metrics().get(taskId).critical()
                    ));
                    idleWorkers.add(workerId);
                    unlockDependents(taskId, analysis, remainingDeps, readyQueue);
                } else {
                    running.add(new RunningTask(taskId, workerId, currentTime, endTime));
                }
            }

            if (executions.size() == analysis.tasksById().size()) {
                break;
            }

            if (running.isEmpty()) {
                throw new IllegalStateException("Scheduler stalled before completing all tasks.");
            }

            currentTime = running.peek().endTime();
            while (!running.isEmpty() && running.peek().endTime() == currentTime) {
                RunningTask finished = running.poll();
                boolean critical = analysis.metrics().get(finished.taskId()).critical();
                executions.add(new ScheduledExecution(
                    finished.taskId(),
                    finished.workerId(),
                    finished.startTime(),
                    finished.endTime(),
                    finished.endTime() - finished.startTime(),
                    critical
                ));
                idleWorkers.add(finished.workerId());
                unlockDependents(finished.taskId(), analysis, remainingDeps, readyQueue);
            }
        }

        executions.sort(
            Comparator.comparingInt(ScheduledExecution::startTime)
                .thenComparingInt(ScheduledExecution::workerId)
                .thenComparing(ScheduledExecution::taskId)
        );

        int sequential = analysis.totalWorkDuration();
        double speedup = maxFinishTime > 0 ? (double) sequential / maxFinishTime : 1.0;
        double capacity = (double) workers * maxFinishTime;
        double utilization = capacity > 0 ? (sequential * 100.0) / capacity : 100.0;

        return new SimulationResult(
            workers,
            maxFinishTime,
            sequential,
            speedup,
            utilization,
            List.copyOf(executions)
        );
    }

    private static void unlockDependents(
        String completedTaskId,
        DagAnalyzer.AnalysisResult analysis,
        Map<String, Integer> remainingDeps,
        PriorityQueue<String> readyQueue
    ) {
        for (String dep : analysis.dependentsById().get(completedTaskId)) {
            int left = remainingDeps.get(dep) - 1;
            remainingDeps.put(dep, left);
            if (left == 0) {
                readyQueue.add(dep);
            }
        }
    }

    public static String renderAsciiGantt(SimulationResult result) {
        int width = 50;
        int totalTime = Math.max(1, result.totalTime());
        StringBuilder sb = new StringBuilder();
        sb.append("Timeline (0s -> ").append(result.totalTime()).append("s, * = critical task)\n");

        for (ScheduledExecution exec : result.executions()) {
            int startCol = (int) Math.floor((exec.startTime() * (double) width) / totalTime);
            int endCol = (int) Math.ceil((exec.endTime() * (double) width) / totalTime);
            if (exec.duration() > 0 && endCol <= startCol) {
                endCol = Math.min(width, startCol + 1);
            }
            StringBuilder bar = new StringBuilder(width);
            for (int c = 0; c < width; c++) {
                if (c >= startCol && c < endCol) {
                    bar.append(exec.critical() ? '#' : '=');
                } else {
                    bar.append('.');
                }
            }
            sb.append(String.format(
                "  W%-2d %-16s %s %3ds..%-3ds (%ds)%s%n",
                exec.workerId(),
                exec.taskId(),
                bar,
                exec.startTime(),
                exec.endTime(),
                exec.duration(),
                exec.critical() ? " *" : ""
            ));
        }
        return sb.toString();
    }
}
