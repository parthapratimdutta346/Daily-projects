import java.util.List;
import java.util.Random;
import java.util.concurrent.atomic.AtomicLong;

/**
 * CLI simulator comparing unprotected traffic vs. Circuit Breaker + Retry Policy
 * under a synthetic upstream outage wave, complete with ASCII state timeline.
 */
public class Main {

    private record SimulationResult(
            String timeline,
            CircuitBreaker.Snapshot snapshot,
            List<CircuitBreaker.Transition> transitions,
            long upstreamCalls,
            long clientSuccesses,
            long clientFailures,
            long totalRetryDelayMs
    ) {}

    public static void main(String[] args) {
        int requests = 40;
        long seed = 42L;
        int windowSize = 8;
        int minCalls = 4;
        double failureThreshold = 50.0;
        long openDurationMs = 1_500L;
        int halfOpenProbes = 2;

        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--requests" -> requests = Integer.parseInt(args[++i]);
                case "--seed" -> seed = Long.parseLong(args[++i]);
                case "--window" -> windowSize = Integer.parseInt(args[++i]);
                case "--min-calls" -> minCalls = Integer.parseInt(args[++i]);
                case "--threshold" -> failureThreshold = Double.parseDouble(args[++i]);
                case "--open-ms" -> openDurationMs = Long.parseLong(args[++i]);
                case "--probes" -> halfOpenProbes = Integer.parseInt(args[++i]);
                case "--help", "-h" -> {
                    printUsage();
                    return;
                }
                default -> {
                    System.err.println("Unknown option: " + args[i]);
                    printUsage();
                    System.exit(1);
                }
            }
        }

        CircuitBreaker.Config cbConfig = new CircuitBreaker.Config(
                windowSize,
                Math.min(minCalls, windowSize),
                failureThreshold,
                250L,
                60.0,
                openDurationMs,
                halfOpenProbes
        );
        RetryPolicy retryPolicy = new RetryPolicy(RetryPolicy.Config.defaults());

        System.out.println("=== Circuit Breaker & Retry Policy Lab (Java 21) ===");
        System.out.printf("Requests=%d | Seed=%d | Window=%d | MinCalls=%d | FailureThreshold=%.1f%% | OpenMs=%d | Probes=%d%n%n",
                requests, seed, cbConfig.windowSize(), cbConfig.minimumCalls(),
                cbConfig.failureRateThreshold(), cbConfig.openDurationMs(), cbConfig.halfOpenPermittedCalls());

        SimulationResult unprotected = runUnprotected(requests, seed);
        SimulationResult protectedRun = runProtected(requests, seed, cbConfig, retryPolicy);

        System.out.println("State Timeline (C=CLOSED, O=OPEN, H=HALF_OPEN):");
        System.out.println("  " + protectedRun.timeline());
        System.out.println();

        System.out.printf("%-24s %10s %10s %10s %10s %12s%n",
                "Mode", "Upstream", "Succeeded", "Failed", "Rejected", "RetryDelay");
        System.out.println("-".repeat(82));
        System.out.printf("%-24s %10d %10d %10d %10d %10dms%n",
                "Unprotected",
                unprotected.upstreamCalls(),
                unprotected.clientSuccesses(),
                unprotected.clientFailures(),
                unprotected.snapshot().rejectedCalls(),
                unprotected.totalRetryDelayMs());
        System.out.printf("%-24s %10d %10d %10d %10d %10dms%n",
                "Breaker + Retry",
                protectedRun.upstreamCalls(),
                protectedRun.clientSuccesses(),
                protectedRun.clientFailures(),
                protectedRun.snapshot().rejectedCalls(),
                protectedRun.totalRetryDelayMs());

        long saved = Math.max(0L, unprotected.upstreamCalls() - protectedRun.upstreamCalls());
        double savedPct = unprotected.upstreamCalls() == 0 ? 0.0 : (saved * 100.0) / unprotected.upstreamCalls();
        System.out.printf("%nUpstream load shed during outage: %d calls (%.1f%% reduction)%n", saved, savedPct);

        System.out.println("\nState Transitions:");
        if (protectedRun.transitions().isEmpty()) {
            System.out.println("  (none)");
        } else {
            for (CircuitBreaker.Transition t : protectedRun.transitions()) {
                System.out.printf("  t=%5dms  %s -> %s  (%s)%n",
                        t.timestampMs(), t.from(), t.to(), t.reason());
            }
        }
    }

    private static SimulationResult runUnprotected(int requests, long seed) {
        Random rng = new Random(seed);
        long upstream = 0L;
        long ok = 0L;
        long fail = 0L;
        StringBuilder timeline = new StringBuilder();

        for (int i = 0; i < requests; i++) {
            upstream++;
            boolean healthy = isUpstreamHealthy(i, requests, rng);
            if (healthy) {
                ok++;
                timeline.append('.');
            } else {
                fail++;
                timeline.append('x');
            }
        }
        CircuitBreaker.Snapshot snap = new CircuitBreaker.Snapshot(
                CircuitBreaker.State.CLOSED, 0, 0, 0, upstream, ok, fail, 0, 0);
        return new SimulationResult(timeline.toString(), snap, List.of(), upstream, ok, fail, 0L);
    }

    private static SimulationResult runProtected(int requests, long seed,
                                                 CircuitBreaker.Config config,
                                                 RetryPolicy retryPolicy) {
        Random rng = new Random(seed);
        AtomicLong clock = new AtomicLong(0L);
        CircuitBreaker breaker = new CircuitBreaker(config, clock::get);

        long upstream = 0L;
        long ok = 0L;
        long fail = 0L;
        long totalRetryDelay = 0L;
        StringBuilder timeline = new StringBuilder();

        for (int i = 0; i < requests; i++) {
            clock.addAndGet(300L);
            boolean succeeded = false;
            boolean blocked = false;

            for (int attempt = 1; attempt <= retryPolicy.getConfig().maxAttempts(); attempt++) {
                if (!breaker.allowRequest()) {
                    blocked = true;
                    break;
                }
                upstream++;
                boolean healthy = isUpstreamHealthy(i, requests, rng);
                long latencyMs = healthy ? 40L + rng.nextInt(50) : 120L + rng.nextInt(180);
                breaker.recordResult(healthy, latencyMs);
                if (healthy) {
                    succeeded = true;
                    break;
                }
                if (attempt < retryPolicy.getConfig().maxAttempts()) {
                    long delay = retryPolicy.computeDelayMs(attempt, rng.nextDouble());
                    totalRetryDelay += delay;
                    clock.addAndGet(delay);
                }
            }

            if (succeeded) {
                ok++;
            } else if (blocked || !succeeded) {
                fail++;
            }
            timeline.append(switch (breaker.getState()) {
                case CLOSED -> 'C';
                case OPEN -> 'O';
                case HALF_OPEN -> 'H';
            });
        }

        return new SimulationResult(
                timeline.toString(),
                breaker.snapshot(),
                breaker.getTransitions(),
                upstream,
                ok,
                fail,
                totalRetryDelay
        );
    }

    /**
     * Simulates three traffic phases: healthy -> severe outage -> recovery.
     */
    private static boolean isUpstreamHealthy(int index, int total, Random rng) {
        double progress = (double) index / Math.max(1, total);
        if (progress < 0.25) {
            return rng.nextDouble() < 0.95;
        }
        if (progress < 0.65) {
            return rng.nextDouble() < 0.15;
        }
        return rng.nextDouble() < 0.95;
    }

    private static void printUsage() {
        System.out.println("""
                Usage: java Main [options]
                  --requests <n>     Number of simulated client requests (default: 40)
                  --seed <n>         Random seed for reproducible traffic (default: 42)
                  --window <n>       Sliding window size (default: 8)
                  --min-calls <n>    Minimum calls before tripping (default: 4)
                  --threshold <pct>  Failure rate threshold percentage (default: 50.0)
                  --open-ms <ms>     Cooldown before HALF_OPEN probe (default: 1500)
                  --probes <n>       Successful probes needed to close (default: 2)
                """);
    }
}
