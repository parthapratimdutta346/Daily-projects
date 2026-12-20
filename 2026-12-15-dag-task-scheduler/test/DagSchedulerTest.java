package dagscheduler;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Self-contained verification test suite for {@code dagscheduler}.
 */
public final class DagSchedulerTest {

    private static int passed = 0;
    private static int failed = 0;

    private DagSchedulerTest() {
    }

    public static void main(String[] args) throws Exception {
        testParserValidAndComments();
        testParserRejectsDuplicatesAndInvalidSyntax();
        testAnalyzerDetectsMissingDependency();
        testAnalyzerDetectsCycleWithExactPath();
        testCriticalPathAndWaves();
        testWorkerSimulationRespectsDependenciesAndWorkers();
        testZeroDurationMilestoneTask();
        testCliJsonAndSampleFile();

        System.out.printf("Test Summary: %d passed, %d failed%n", passed, failed);
        if (failed > 0) {
            System.exit(1);
        }
    }

    private static void testParserValidAndComments() {
        runTest("testParserValidAndComments", () -> {
            String input = """
                # Leading comment
                task init 2s

                task build 5 after init # inline comment
                task docs  3 after init
                """;
            List<TaskSpec> specs = DagParser.parse(input);
            assertEquals(3, specs.size(), "task count");
            assertEquals("init", specs.get(0).id(), "first id");
            assertEquals(2, specs.get(0).duration(), "init duration");
            assertEquals(List.of("init"), specs.get(1).dependencies(), "build deps");
        });
    }

    private static void testParserRejectsDuplicatesAndInvalidSyntax() {
        runTest("testParserRejectsDuplicatesAndInvalidSyntax", () -> {
            assertThrows(IllegalArgumentException.class, "duplicate task id", () ->
                DagParser.parse("task a 2\ntask a 4")
            );
            assertThrows(IllegalArgumentException.class, "negative duration", () ->
                DagParser.parse("task a -3")
            );
            assertThrows(IllegalArgumentException.class, "expected 'task", () ->
                DagParser.parse("job a 3")
            );
        });
    }

    private static void testAnalyzerDetectsMissingDependency() {
        runTest("testAnalyzerDetectsMissingDependency", () -> {
            List<TaskSpec> specs = DagParser.parse("task deploy 4 after build");
            assertThrows(IllegalArgumentException.class, "unknown task 'build'", () ->
                DagAnalyzer.analyze(specs)
            );
        });
    }

    private static void testAnalyzerDetectsCycleWithExactPath() {
        runTest("testAnalyzerDetectsCycleWithExactPath", () -> {
            List<TaskSpec> specs = DagParser.parse("""
                task a 2 after c
                task b 3 after a
                task c 4 after b
                """);
            assertThrows(IllegalArgumentException.class, "Dependency cycle detected:", () ->
                DagAnalyzer.analyze(specs)
            );

            List<TaskSpec> selfCycle = DagParser.parse("task self 1 after self");
            assertThrows(IllegalArgumentException.class, "self -> self", () ->
                DagAnalyzer.analyze(selfCycle)
            );
        });
    }

    private static void testCriticalPathAndWaves() {
        runTest("testCriticalPathAndWaves", () -> {
            List<TaskSpec> specs = DagParser.parse("""
                task start   2
                task fast    3 after start
                task slow    9 after start
                task finish  4 after fast, slow
                """);
            DagAnalyzer.AnalysisResult res = DagAnalyzer.analyze(specs);

            assertEquals(15, res.makespan(), "makespan");
            assertEquals(18, res.totalWorkDuration(), "total work");
            assertEquals(List.of("start", "slow", "finish"), res.criticalPath(), "critical path");
            assertEquals(3, res.waves().size(), "wave count");
            assertEquals(List.of("fast", "slow"), res.waves().get(1), "wave 1");

            DagAnalyzer.TaskMetrics fast = res.metrics().get("fast");
            assertEquals(2, fast.earliestStart(), "fast ES");
            assertEquals(5, fast.earliestFinish(), "fast EF");
            assertEquals(8, fast.latestStart(), "fast LS");
            assertEquals(11, fast.latestFinish(), "fast LF");
            assertEquals(6, fast.slack(), "fast slack");
            assertFalse(fast.critical(), "fast should not be critical");
        });
    }

    private static void testWorkerSimulationRespectsDependenciesAndWorkers() {
        runTest("testWorkerSimulationRespectsDependenciesAndWorkers", () -> {
            List<TaskSpec> specs = DagParser.parse(DagParser.defaultSampleContent());
            DagAnalyzer.AnalysisResult analysis = DagAnalyzer.analyze(specs);

            WorkerSimulator.SimulationResult singleWorker = WorkerSimulator.simulate(analysis, 1);
            assertEquals(analysis.totalWorkDuration(), singleWorker.totalTime(), "1-worker equals total work");

            WorkerSimulator.SimulationResult twoWorkers = WorkerSimulator.simulate(analysis, 2);
            assertTrue(
                twoWorkers.totalTime() >= analysis.makespan(),
                "2-worker duration must be >= unbounded makespan"
            );
            assertTrue(
                twoWorkers.totalTime() < singleWorker.totalTime(),
                "2 workers should finish faster than 1 worker"
            );
            verifyScheduleInvariants(analysis, twoWorkers);

            WorkerSimulator.SimulationResult manyWorkers = WorkerSimulator.simulate(analysis, 16);
            assertEquals(analysis.makespan(), manyWorkers.totalTime(), "16-worker equals unbounded makespan");
            verifyScheduleInvariants(analysis, manyWorkers);
        });
    }

    private static void testZeroDurationMilestoneTask() {
        runTest("testZeroDurationMilestoneTask", () -> {
            List<TaskSpec> specs = DagParser.parse("""
                task prep 4
                task gate 0 after prep
                task run  5 after gate
                """);
            DagAnalyzer.AnalysisResult analysis = DagAnalyzer.analyze(specs);
            assertEquals(9, analysis.makespan(), "milestone makespan");
            WorkerSimulator.SimulationResult sim = WorkerSimulator.simulate(analysis, 1);
            assertEquals(9, sim.totalTime(), "milestone simulation totalTime");
            verifyScheduleInvariants(analysis, sim);
        });
    }

    private static void testCliJsonAndSampleFile() throws Exception {
        runTest("testCliJsonAndSampleFile", () -> {
            PrintStream originalOut = System.out;
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            try (PrintStream capture = new PrintStream(buffer, true, StandardCharsets.UTF_8)) {
                System.setOut(capture);
                int code = Main.run(new String[] {
                    "simulate", "--file", Path.of("sample-pipeline.dag").toString(), "--workers", "3", "--json"
                });
                assertEquals(0, code, "CLI exit code");
            } finally {
                System.setOut(originalOut);
            }
            String json = buffer.toString(StandardCharsets.UTF_8);
            assertTrue(json.contains("\"workers\": 3"), "JSON workers field");
            assertTrue(json.contains("\"criticalPath\":"), "JSON criticalPath field");
            assertTrue(json.contains("\"executions\":"), "JSON executions field");
        });
    }

    private static void verifyScheduleInvariants(
        DagAnalyzer.AnalysisResult analysis,
        WorkerSimulator.SimulationResult sim
    ) {
        Map<String, WorkerSimulator.ScheduledExecution> byTask = new HashMap<>();
        for (WorkerSimulator.ScheduledExecution exec : sim.executions()) {
            byTask.put(exec.taskId(), exec);
            assertTrue(
                exec.workerId() >= 1 && exec.workerId() <= sim.workers(),
                "workerId out of range: " + exec.workerId()
            );
            assertEquals(
                exec.duration(),
                exec.endTime() - exec.startTime(),
                "duration mismatch for " + exec.taskId()
            );
        }

        assertEquals(analysis.tasksById().size(), byTask.size(), "all tasks scheduled");

        for (TaskSpec spec : analysis.tasksById().values()) {
            WorkerSimulator.ScheduledExecution exec = byTask.get(spec.id());
            for (String dep : spec.dependencies()) {
                WorkerSimulator.ScheduledExecution depExec = byTask.get(dep);
                assertTrue(
                    exec.startTime() >= depExec.endTime(),
                    spec.id() + " started at " + exec.startTime() + " before " + dep + " finished at " + depExec.endTime()
                );
            }
        }

        for (int w = 1; w <= sim.workers(); w++) {
            int worker = w;
            List<WorkerSimulator.ScheduledExecution> workerExecs = sim.executions().stream()
                .filter(e -> e.workerId() == worker && e.duration() > 0)
                .toList();
            for (int i = 1; i < workerExecs.size(); i++) {
                WorkerSimulator.ScheduledExecution prev = workerExecs.get(i - 1);
                WorkerSimulator.ScheduledExecution curr = workerExecs.get(i);
                assertTrue(
                    curr.startTime() >= prev.endTime(),
                    "Worker " + worker + " overlap between " + prev.taskId() + " and " + curr.taskId()
                );
            }
        }
    }

    @FunctionalInterface
    private interface ThrowingRunnable {
        void run() throws Exception;
    }

    private static void runTest(String name, ThrowingRunnable body) {
        try {
            body.run();
            passed++;
            System.out.println("[PASS] " + name);
        } catch (Throwable t) {
            failed++;
            System.err.println("[FAIL] " + name + ": " + t.getMessage());
        }
    }

    private static void assertEquals(Object expected, Object actual, String label) {
        if (!java.util.Objects.equals(expected, actual)) {
            throw new AssertionError(label + " expected <" + expected + "> but was <" + actual + ">");
        }
    }

    private static void assertTrue(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }

    private static void assertFalse(boolean condition, String message) {
        if (condition) {
            throw new AssertionError(message);
        }
    }

    private static void assertThrows(
        Class<? extends Throwable> expectedType,
        String expectedMessagePart,
        ThrowingRunnable action
    ) {
        try {
            action.run();
        } catch (Throwable ex) {
            if (!expectedType.isInstance(ex)) {
                throw new AssertionError("Expected " + expectedType.getSimpleName() + " but got " + ex.getClass().getSimpleName());
            }
            if (expectedMessagePart != null && (ex.getMessage() == null || !ex.getMessage().contains(expectedMessagePart))) {
                throw new AssertionError("Expected message containing '" + expectedMessagePart + "' but got '" + ex.getMessage() + "'");
            }
            return;
        }
        throw new AssertionError("Expected " + expectedType.getSimpleName() + " to be thrown, but nothing was thrown.");
    }
}
