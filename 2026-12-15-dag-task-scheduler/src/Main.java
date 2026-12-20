package dagscheduler;

import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;

/**
 * CLI entrypoint for inspecting, analyzing, and simulating task DAGs.
 */
public final class Main {

    private Main() {
    }

    public static void main(String[] args) {
        try {
            int exitCode = run(args);
            if (exitCode != 0) {
                System.exit(exitCode);
            }
        } catch (IllegalArgumentException | IOException ex) {
            System.err.println("Error: " + ex.getMessage());
            System.exit(1);
        }
    }

    static int run(String[] args) throws IOException {
        if (args.length > 0 && ("--help".equals(args[0]) || "-h".equals(args[0]))) {
            printHelp();
            return 0;
        }

        String command = "simulate";
        int idx = 0;
        if (args.length > 0 && !args[0].startsWith("-")) {
            command = args[0].toLowerCase(Locale.ROOT);
            idx = 1;
        }

        Path filePath = null;
        int workers = 2;
        boolean json = false;

        while (idx < args.length) {
            String arg = args[idx];
            switch (arg) {
                case "--file", "-f" -> {
                    if (idx + 1 >= args.length) {
                        throw new IllegalArgumentException("Missing path after " + arg);
                    }
                    filePath = Path.of(args[++idx]);
                }
                case "--workers", "-w" -> {
                    if (idx + 1 >= args.length) {
                        throw new IllegalArgumentException("Missing integer after " + arg);
                    }
                    try {
                        workers = Integer.parseInt(args[++idx]);
                    } catch (NumberFormatException ex) {
                        throw new IllegalArgumentException("Invalid worker count: '" + args[idx] + "'.");
                    }
                }
                case "--json" -> json = true;
                case "--help", "-h" -> {
                    printHelp();
                    return 0;
                }
                default -> throw new IllegalArgumentException("Unknown option: " + arg);
            }
            idx++;
        }

        List<TaskSpec> specs = filePath != null
            ? DagParser.parseFile(filePath)
            : DagParser.parse(DagParser.defaultSampleContent());

        DagAnalyzer.AnalysisResult analysis = DagAnalyzer.analyze(specs);

        switch (command) {
            case "analyze" -> {
                if (json) {
                    System.out.println(formatAnalysisJson(analysis));
                } else {
                    System.out.print(formatAnalysisText(analysis));
                }
                return 0;
            }
            case "simulate" -> {
                WorkerSimulator.SimulationResult sim = WorkerSimulator.simulate(analysis, workers);
                if (json) {
                    System.out.println(formatSimulationJson(analysis, sim));
                } else {
                    System.out.print(formatAnalysisText(analysis));
                    System.out.println();
                    System.out.print(formatSimulationText(sim));
                }
                return 0;
            }
            default -> throw new IllegalArgumentException(
                "Unknown command '" + command + "'. Expected 'analyze' or 'simulate'."
            );
        }
    }

    private static void printHelp() {
        System.out.println("""
            DAG Task & Build Dependency Scheduler (Java 21)

            Usage:
              java -cp out dagscheduler.Main [analyze|simulate] [options]

            Commands:
              analyze                 Compute waves, CPM timing, slack, and critical path
              simulate                Run analyze + N-worker constrained schedule simulation (default)

            Options:
              -f, --file <path>       Path to .dag file (defaults to built-in CI/CD sample)
              -w, --workers <n>       Number of parallel workers for simulate (default: 2)
                  --json              Emit machine-readable JSON output
              -h, --help              Show this help text
            """);
    }

    private static String formatAnalysisText(DagAnalyzer.AnalysisResult analysis) {
        StringBuilder sb = new StringBuilder();
        sb.append("=== DAG Critical Path Analysis ===\n");
        sb.append(String.format(
            "Tasks: %d | Total Work: %ds | Min Makespan (unbounded): %ds%n",
            analysis.tasksById().size(),
            analysis.totalWorkDuration(),
            analysis.makespan()
        ));
        sb.append("Critical Path: ").append(String.join(" -> ", analysis.criticalPath())).append("\n\n");

        sb.append("Parallel Execution Waves:\n");
        for (int w = 0; w < analysis.waves().size(); w++) {
            sb.append(String.format("  Wave %d: %s%n", w, String.join(", ", analysis.waves().get(w))));
        }

        sb.append("\nTask CPM Table:\n");
        sb.append(String.format(
            "  %-16s %4s %4s %4s %4s %4s %4s %5s  %s%n",
            "TASK", "DUR", "WAVE", "ES", "EF", "LS", "LF", "SLACK", "CRITICAL"
        ));
        for (String id : analysis.topologicalOrder()) {
            DagAnalyzer.TaskMetrics m = analysis.metrics().get(id);
            sb.append(String.format(
                "  %-16s %4d %4d %4d %4d %4d %4d %5d  %s%n",
                m.id(),
                m.duration(),
                m.wave(),
                m.earliestStart(),
                m.earliestFinish(),
                m.latestStart(),
                m.latestFinish(),
                m.slack(),
                m.critical() ? "YES" : "no"
            ));
        }
        return sb.toString();
    }

    private static String formatSimulationText(WorkerSimulator.SimulationResult sim) {
        StringBuilder sb = new StringBuilder();
        sb.append(String.format(
            "=== Worker Simulation (%d workers) ===%n",
            sim.workers()
        ));
        sb.append(String.format(
            Locale.ROOT,
            "Simulated Duration: %ds (sequential: %ds, speedup: %.2fx, utilization: %.1f%%)%n%n",
            sim.totalTime(),
            sim.sequentialTime(),
            sim.speedup(),
            sim.utilizationPercent()
        ));
        sb.append(WorkerSimulator.renderAsciiGantt(sim));
        return sb.toString();
    }

    private static String formatAnalysisJson(DagAnalyzer.AnalysisResult analysis) {
        StringBuilder sb = new StringBuilder();
        sb.append("{\n");
        sb.append("  \"taskCount\": ").append(analysis.tasksById().size()).append(",\n");
        sb.append("  \"totalWorkDuration\": ").append(analysis.totalWorkDuration()).append(",\n");
        sb.append("  \"makespan\": ").append(analysis.makespan()).append(",\n");
        sb.append("  \"criticalPath\": ").append(jsonStringArray(analysis.criticalPath())).append(",\n");
        sb.append("  \"waves\": [\n");
        for (int i = 0; i < analysis.waves().size(); i++) {
            sb.append("    ").append(jsonStringArray(analysis.waves().get(i)));
            sb.append(i + 1 < analysis.waves().size() ? ",\n" : "\n");
        }
        sb.append("  ],\n");
        sb.append("  \"tasks\": [\n");
        List<String> order = analysis.topologicalOrder();
        for (int i = 0; i < order.size(); i++) {
            DagAnalyzer.TaskMetrics m = analysis.metrics().get(order.get(i));
            sb.append("    {")
                .append("\"id\": ").append(jsonString(m.id())).append(", ")
                .append("\"duration\": ").append(m.duration()).append(", ")
                .append("\"wave\": ").append(m.wave()).append(", ")
                .append("\"earliestStart\": ").append(m.earliestStart()).append(", ")
                .append("\"earliestFinish\": ").append(m.earliestFinish()).append(", ")
                .append("\"latestStart\": ").append(m.latestStart()).append(", ")
                .append("\"latestFinish\": ").append(m.latestFinish()).append(", ")
                .append("\"slack\": ").append(m.slack()).append(", ")
                .append("\"critical\": ").append(m.critical())
                .append("}");
            sb.append(i + 1 < order.size() ? ",\n" : "\n");
        }
        sb.append("  ]\n");
        sb.append("}");
        return sb.toString();
    }

    private static String formatSimulationJson(
        DagAnalyzer.AnalysisResult analysis,
        WorkerSimulator.SimulationResult sim
    ) {
        StringBuilder sb = new StringBuilder();
        sb.append("{\n");
        sb.append("  \"workers\": ").append(sim.workers()).append(",\n");
        sb.append("  \"makespanUnbounded\": ").append(analysis.makespan()).append(",\n");
        sb.append("  \"simulatedDuration\": ").append(sim.totalTime()).append(",\n");
        sb.append("  \"sequentialDuration\": ").append(sim.sequentialTime()).append(",\n");
        sb.append(String.format(Locale.ROOT, "  \"speedup\": %.4f,%n", sim.speedup()));
        sb.append(String.format(Locale.ROOT, "  \"utilizationPercent\": %.2f,%n", sim.utilizationPercent()));
        sb.append("  \"criticalPath\": ").append(jsonStringArray(analysis.criticalPath())).append(",\n");
        sb.append("  \"executions\": [\n");
        List<WorkerSimulator.ScheduledExecution> execs = sim.executions();
        for (int i = 0; i < execs.size(); i++) {
            WorkerSimulator.ScheduledExecution e = execs.get(i);
            sb.append("    {")
                .append("\"taskId\": ").append(jsonString(e.taskId())).append(", ")
                .append("\"workerId\": ").append(e.workerId()).append(", ")
                .append("\"startTime\": ").append(e.startTime()).append(", ")
                .append("\"endTime\": ").append(e.endTime()).append(", ")
                .append("\"duration\": ").append(e.duration()).append(", ")
                .append("\"critical\": ").append(e.critical())
                .append("}");
            sb.append(i + 1 < execs.size() ? ",\n" : "\n");
        }
        sb.append("  ]\n");
        sb.append("}");
        return sb.toString();
    }

    private static String jsonStringArray(List<String> items) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) {
                sb.append(", ");
            }
            sb.append(jsonString(items.get(i)));
        }
        sb.append("]");
        return sb.toString();
    }

    private static String jsonString(String value) {
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            switch (ch) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> sb.append(ch);
            }
        }
        sb.append("\"");
        return sb.toString();
    }
}
