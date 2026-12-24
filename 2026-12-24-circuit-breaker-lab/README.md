# Circuit Breaker & Retry Policy Lab (Java 21)

A zero-dependency Java 21 library, CLI simulator, and test suite implementing a **Circuit Breaker** (`CLOSED` / `OPEN` / `HALF_OPEN`) with sliding-window failure & slow-call tracking, paired with an **exponential backoff Retry Policy** with deterministic jitter.

## Features

- **Three-state Circuit Breaker** (`CLOSED`, `OPEN`, `HALF_OPEN`) with configurable window size, minimum calls, failure rate threshold, slow-call duration/rate threshold, open cooldown duration, and half-open probe count.
- **Injectable clock** (`LongSupplier`) for deterministic simulations and unit tests.
- **Transition audit log** capturing every state change with timestamp and human-readable reason.
- **Exponential backoff with jitter** (`RetryPolicy`) with capped maximum delay.
- **Side-by-side CLI simulation** comparing unprotected traffic vs. breaker + retry traffic across healthy, outage, and recovery phases with an ASCII state timeline.

## Requirements

- Java 21 (JDK 17+ compatible)

## Compile, Test, and Run

```bash
cd 2026-12-24-circuit-breaker-lab

# Compile all sources
javac CircuitBreaker.java RetryPolicy.java Main.java CircuitBreakerTest.java

# Run unit tests
java CircuitBreakerTest

# Run default simulation
java Main

# Customize simulation parameters
java Main --requests 60 --seed 99 --window 10 --min-calls 5 --threshold 50 --open-ms 1800 --probes 3
```

## Example Output

Running `java Main` prints:
1. An ASCII state timeline (`C=CLOSED`, `O=OPEN`, `H=HALF_OPEN`) across all client requests.
2. A comparison table showing upstream calls, successes, failures, rejected fast-fails, and cumulative retry delay.
3. The percentage of upstream load shed during the outage window.
4. Timestamped state transitions with the exact trigger reason.
