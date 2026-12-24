import java.util.concurrent.atomic.AtomicLong;

/**
 * Standalone zero-dependency test suite for CircuitBreaker and RetryPolicy.
 */
public class CircuitBreakerTest {

    private static int passed = 0;

    public static void main(String[] args) {
        testStaysClosedBelowMinimumCalls();
        testTripsOpenOnFailureRateThreshold();
        testRejectsCallsWhileOpenAndTransitionsToHalfOpen();
        testRecoversFromHalfOpenToClosed();
        testReopensWhenHalfOpenProbeFails();
        testTripsOnSlowCallRate();
        testSlidingWindowEvictsOldestCalls();
        testExecuteThrowsCircuitOpenException();
        testResetRestoresCleanState();
        testRetryPolicyBackoffAndJitter();

        System.out.printf("ALL %d TESTS PASSED%n", passed);
    }

    private static void testStaysClosedBelowMinimumCalls() {
        AtomicLong clock = new AtomicLong(0L);
        CircuitBreaker cb = new CircuitBreaker(new CircuitBreaker.Config(6, 4, 50.0, 200L, 60.0, 1000L, 2), clock::get);
        for (int i = 0; i < 3; i++) {
            assertTrue(cb.allowRequest(), "request should be allowed below minCalls");
            cb.recordResult(false, 50L);
        }
        assertEquals(CircuitBreaker.State.CLOSED, cb.getState(), "should remain CLOSED below minimumCalls");
        pass("testStaysClosedBelowMinimumCalls");
    }

    private static void testTripsOpenOnFailureRateThreshold() {
        AtomicLong clock = new AtomicLong(100L);
        CircuitBreaker cb = new CircuitBreaker(new CircuitBreaker.Config(6, 4, 50.0, 200L, 60.0, 1000L, 2), clock::get);
        cb.recordResult(true, 20L);
        cb.recordResult(true, 20L);
        cb.recordResult(false, 20L);
        cb.recordResult(false, 20L);
        assertEquals(CircuitBreaker.State.OPEN, cb.getState(), "50% failure rate at minCalls=4 should trip OPEN");
        assertEquals(1, cb.getTransitions().size(), "should record exactly one transition");
        pass("testTripsOpenOnFailureRateThreshold");
    }

    private static void testRejectsCallsWhileOpenAndTransitionsToHalfOpen() {
        AtomicLong clock = new AtomicLong(0L);
        CircuitBreaker cb = new CircuitBreaker(new CircuitBreaker.Config(4, 2, 50.0, 200L, 60.0, 500L, 2), clock::get);
        cb.recordResult(false, 10L);
        cb.recordResult(false, 10L);
        assertEquals(CircuitBreaker.State.OPEN, cb.getState(), "should be OPEN");

        clock.set(200L);
        assertTrue(!cb.allowRequest(), "should reject before cooldown");
        assertEquals(1L, cb.snapshot().rejectedCalls(), "rejected count should increment");

        clock.set(500L);
        assertTrue(cb.allowRequest(), "should allow first probe after cooldown");
        assertEquals(CircuitBreaker.State.HALF_OPEN, cb.getState(), "should enter HALF_OPEN");
        assertTrue(cb.allowRequest(), "should allow second probe");
        assertTrue(!cb.allowRequest(), "should reject third concurrent probe above limit");
        pass("testRejectsCallsWhileOpenAndTransitionsToHalfOpen");
    }

    private static void testRecoversFromHalfOpenToClosed() {
        AtomicLong clock = new AtomicLong(0L);
        CircuitBreaker cb = new CircuitBreaker(new CircuitBreaker.Config(4, 2, 50.0, 200L, 60.0, 500L, 2), clock::get);
        cb.recordResult(false, 10L);
        cb.recordResult(false, 10L);

        clock.set(600L);
        assertTrue(cb.allowRequest(), "probe 1");
        cb.recordResult(true, 25L);
        assertEquals(CircuitBreaker.State.HALF_OPEN, cb.getState(), "still HALF_OPEN after 1/2 probes");
        assertTrue(cb.allowRequest(), "probe 2");
        cb.recordResult(true, 25L);
        assertEquals(CircuitBreaker.State.CLOSED, cb.getState(), "should recover to CLOSED after 2/2 probes");
        pass("testRecoversFromHalfOpenToClosed");
    }

    private static void testReopensWhenHalfOpenProbeFails() {
        AtomicLong clock = new AtomicLong(0L);
        CircuitBreaker cb = new CircuitBreaker(new CircuitBreaker.Config(4, 2, 50.0, 200L, 60.0, 500L, 2), clock::get);
        cb.recordResult(false, 10L);
        cb.recordResult(false, 10L);

        clock.set(600L);
        assertTrue(cb.allowRequest(), "probe 1");
        cb.recordResult(false, 25L);
        assertEquals(CircuitBreaker.State.OPEN, cb.getState(), "failed probe must re-open breaker");
        clock.set(900L);
        assertTrue(!cb.allowRequest(), "must stay OPEN until new cooldown elapses");
        pass("testReopensWhenHalfOpenProbeFails");
    }

    private static void testTripsOnSlowCallRate() {
        AtomicLong clock = new AtomicLong(0L);
        CircuitBreaker cb = new CircuitBreaker(new CircuitBreaker.Config(4, 4, 80.0, 100L, 50.0, 500L, 1), clock::get);
        cb.recordResult(true, 120L);
        cb.recordResult(true, 150L);
        cb.recordResult(true, 30L);
        cb.recordResult(true, 20L);
        assertEquals(CircuitBreaker.State.OPEN, cb.getState(), "50% slow-call rate should trip OPEN");
        pass("testTripsOnSlowCallRate");
    }

    private static void testSlidingWindowEvictsOldestCalls() {
        AtomicLong clock = new AtomicLong(0L);
        CircuitBreaker cb = new CircuitBreaker(new CircuitBreaker.Config(4, 4, 50.0, 200L, 80.0, 500L, 1), clock::get);
        cb.recordResult(false, 10L);
        cb.recordResult(true, 10L);
        cb.recordResult(true, 10L);
        cb.recordResult(true, 10L);
        assertEquals(CircuitBreaker.State.CLOSED, cb.getState(), "25% failure rate stays CLOSED");

        cb.recordResult(true, 10L);
        assertEquals(0.0, cb.snapshot().failureRatePercent(), "oldest failure should have been evicted");
        pass("testSlidingWindowEvictsOldestCalls");
    }

    private static void testExecuteThrowsCircuitOpenException() {
        AtomicLong clock = new AtomicLong(0L);
        CircuitBreaker cb = new CircuitBreaker(new CircuitBreaker.Config(2, 2, 50.0, 200L, 80.0, 1000L, 1), clock::get);
        try {
            cb.execute(() -> {
                throw new RuntimeException("boom");
            });
        } catch (RuntimeException expected) {
            // expected
        }
        try {
            cb.execute(() -> {
                throw new RuntimeException("boom");
            });
        } catch (RuntimeException expected) {
            // expected
        }

        boolean threwOpen = false;
        try {
            cb.execute(() -> "ok");
        } catch (CircuitBreaker.CircuitOpenException ex) {
            threwOpen = true;
        }
        assertTrue(threwOpen, "execute should throw CircuitOpenException when OPEN");
        pass("testExecuteThrowsCircuitOpenException");
    }

    private static void testResetRestoresCleanState() {
        AtomicLong clock = new AtomicLong(0L);
        CircuitBreaker cb = new CircuitBreaker(new CircuitBreaker.Config(2, 2, 50.0, 200L, 80.0, 1000L, 1), clock::get);
        cb.recordResult(false, 10L);
        cb.recordResult(false, 10L);
        assertEquals(CircuitBreaker.State.OPEN, cb.getState(), "should be OPEN");

        cb.reset();
        CircuitBreaker.Snapshot snap = cb.snapshot();
        assertEquals(CircuitBreaker.State.CLOSED, snap.state(), "reset should restore CLOSED");
        assertEquals(0L, snap.totalCalls(), "reset should clear counters");
        assertEquals(0, snap.windowCalls(), "reset should clear window");
        pass("testResetRestoresCleanState");
    }

    private static void testRetryPolicyBackoffAndJitter() {
        RetryPolicy noJitter = new RetryPolicy(new RetryPolicy.Config(4, 100L, 2.0, 350L, 0.0));
        assertEquals(100L, noJitter.computeDelayMs(1, 0.5), "attempt 1 delay");
        assertEquals(200L, noJitter.computeDelayMs(2, 0.5), "attempt 2 delay");
        assertEquals(350L, noJitter.computeDelayMs(3, 0.5), "attempt 3 capped delay");

        RetryPolicy withJitter = new RetryPolicy(new RetryPolicy.Config(3, 100L, 2.0, 1000L, 0.2));
        assertEquals(80L, withJitter.computeDelayMs(1, 0.0), "min jitter bound");
        assertEquals(120L, withJitter.computeDelayMs(1, 1.0), "max jitter bound");
        pass("testRetryPolicyBackoffAndJitter");
    }

    private static void assertTrue(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }

    private static void assertEquals(Object expected, Object actual, String message) {
        if (!expected.equals(actual)) {
            throw new AssertionError(message + " (expected=" + expected + ", actual=" + actual + ")");
        }
    }

    private static void pass(String testName) {
        passed++;
        System.out.println("PASS: " + testName);
    }
}
