import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Objects;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Zero-dependency Circuit Breaker state machine with sliding-window failure
 * and slow-call tracking, transition history, and an injectable clock.
 */
public class CircuitBreaker {

    public enum State {
        CLOSED,
        OPEN,
        HALF_OPEN
    }

    public record Config(
            int windowSize,
            int minimumCalls,
            double failureRateThreshold,
            long slowCallDurationMs,
            double slowCallRateThreshold,
            long openDurationMs,
            int halfOpenPermittedCalls
    ) {
        public Config {
            if (windowSize <= 0) {
                throw new IllegalArgumentException("windowSize must be > 0");
            }
            if (minimumCalls <= 0 || minimumCalls > windowSize) {
                throw new IllegalArgumentException("minimumCalls must be in [1, windowSize]");
            }
            if (failureRateThreshold <= 0.0 || failureRateThreshold > 100.0) {
                throw new IllegalArgumentException("failureRateThreshold must be in (0, 100]");
            }
            if (slowCallDurationMs <= 0) {
                throw new IllegalArgumentException("slowCallDurationMs must be > 0");
            }
            if (slowCallRateThreshold <= 0.0 || slowCallRateThreshold > 100.0) {
                throw new IllegalArgumentException("slowCallRateThreshold must be in (0, 100]");
            }
            if (openDurationMs < 0) {
                throw new IllegalArgumentException("openDurationMs must be >= 0");
            }
            if (halfOpenPermittedCalls <= 0) {
                throw new IllegalArgumentException("halfOpenPermittedCalls must be > 0");
            }
        }

        public static Config defaults() {
            return new Config(10, 5, 50.0, 250L, 60.0, 5_000L, 3);
        }
    }

    public record Transition(long timestampMs, State from, State to, String reason) {}

    public record Snapshot(
            State state,
            int windowCalls,
            double failureRatePercent,
            double slowCallRatePercent,
            long totalCalls,
            long succeededCalls,
            long failedCalls,
            long slowCalls,
            long rejectedCalls
    ) {}

    private record CallOutcome(boolean failed, boolean slow) {}

    public static class CircuitOpenException extends RuntimeException {
        public CircuitOpenException(String message) {
            super(message);
        }
    }

    private final Config config;
    private final LongSupplier clockMs;
    private final Deque<CallOutcome> window = new ArrayDeque<>();
    private final List<Transition> transitions = new ArrayList<>();

    private State state = State.CLOSED;
    private long openedAtMs = 0L;
    private int halfOpenAttempts = 0;
    private int halfOpenSuccesses = 0;

    private long totalCalls = 0L;
    private long succeededCalls = 0L;
    private long failedCalls = 0L;
    private long slowCalls = 0L;
    private long rejectedCalls = 0L;

    public CircuitBreaker(Config config) {
        this(config, System::currentTimeMillis);
    }

    public CircuitBreaker(Config config, LongSupplier clockMs) {
        this.config = Objects.requireNonNull(config, "config");
        this.clockMs = Objects.requireNonNull(clockMs, "clockMs");
    }

    public synchronized boolean allowRequest() {
        long now = clockMs.getAsLong();
        if (state == State.OPEN) {
            if (now - openedAtMs >= config.openDurationMs()) {
                transitionTo(State.HALF_OPEN, now, "cooldown elapsed");
                halfOpenAttempts = 1;
                halfOpenSuccesses = 0;
                return true;
            }
            rejectedCalls++;
            return false;
        }
        if (state == State.HALF_OPEN) {
            if (halfOpenAttempts >= config.halfOpenPermittedCalls()) {
                rejectedCalls++;
                return false;
            }
            halfOpenAttempts++;
            return true;
        }
        return true;
    }

    public synchronized void recordResult(boolean success, long durationMs) {
        long now = clockMs.getAsLong();
        boolean isSlow = durationMs >= config.slowCallDurationMs();
        totalCalls++;
        if (success) {
            succeededCalls++;
        } else {
            failedCalls++;
        }
        if (isSlow) {
            slowCalls++;
        }

        if (state == State.HALF_OPEN) {
            if (!success || isSlow) {
                transitionTo(
                        State.OPEN,
                        now,
                        !success ? "half-open probe failed" : "half-open probe was slow (" + durationMs + "ms)"
                );
                openedAtMs = now;
                halfOpenAttempts = 0;
                halfOpenSuccesses = 0;
                return;
            }
            halfOpenSuccesses++;
            if (halfOpenSuccesses >= config.halfOpenPermittedCalls()) {
                transitionTo(State.CLOSED, now, "all " + halfOpenSuccesses + " half-open probes succeeded");
                window.clear();
                halfOpenAttempts = 0;
                halfOpenSuccesses = 0;
            }
            return;
        }

        if (state != State.CLOSED) {
            return;
        }

        if (window.size() == config.windowSize()) {
            window.removeFirst();
        }
        window.addLast(new CallOutcome(!success, isSlow));

        if (window.size() < config.minimumCalls()) {
            return;
        }

        double failureRate = computeFailureRate();
        double slowRate = computeSlowRate();
        if (failureRate >= config.failureRateThreshold()) {
            transitionTo(State.OPEN, now, String.format("failure rate %.1f%% >= %.1f%%", failureRate, config.failureRateThreshold()));
            openedAtMs = now;
        } else if (slowRate >= config.slowCallRateThreshold()) {
            transitionTo(State.OPEN, now, String.format("slow-call rate %.1f%% >= %.1f%%", slowRate, config.slowCallRateThreshold()));
            openedAtMs = now;
        }
    }

    public <T> T execute(Supplier<T> action) {
        if (!allowRequest()) {
            throw new CircuitOpenException("Circuit breaker is " + getState());
        }
        long start = clockMs.getAsLong();
        try {
            T result = action.get();
            recordResult(true, Math.max(0L, clockMs.getAsLong() - start));
            return result;
        } catch (RuntimeException ex) {
            recordResult(false, Math.max(0L, clockMs.getAsLong() - start));
            throw ex;
        }
    }

    public synchronized void reset() {
        long now = clockMs.getAsLong();
        if (state != State.CLOSED) {
            transitionTo(State.CLOSED, now, "manual reset");
        }
        window.clear();
        halfOpenAttempts = 0;
        halfOpenSuccesses = 0;
        openedAtMs = 0L;
        totalCalls = 0L;
        succeededCalls = 0L;
        failedCalls = 0L;
        slowCalls = 0L;
        rejectedCalls = 0L;
    }

    public synchronized State getState() {
        return state;
    }

    public synchronized Config getConfig() {
        return config;
    }

    public synchronized List<Transition> getTransitions() {
        return List.copyOf(transitions);
    }

    public synchronized Snapshot snapshot() {
        return new Snapshot(
                state,
                window.size(),
                computeFailureRate(),
                computeSlowRate(),
                totalCalls,
                succeededCalls,
                failedCalls,
                slowCalls,
                rejectedCalls
        );
    }

    private double computeFailureRate() {
        if (window.isEmpty()) {
            return 0.0;
        }
        long failures = window.stream().filter(CallOutcome::failed).count();
        return (failures * 100.0) / window.size();
    }

    private double computeSlowRate() {
        if (window.isEmpty()) {
            return 0.0;
        }
        long slows = window.stream().filter(CallOutcome::slow).count();
        return (slows * 100.0) / window.size();
    }

    private void transitionTo(State next, long now, String reason) {
        State previous = this.state;
        this.state = next;
        transitions.add(new Transition(now, previous, next, reason));
    }
}
