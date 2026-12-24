import java.util.Objects;

/**
 * Exponential backoff retry delay calculator with optional deterministic jitter.
 */
public class RetryPolicy {

    public record Config(
            int maxAttempts,
            long baseDelayMs,
            double multiplier,
            long maxDelayMs,
            double jitterRatio
    ) {
        public Config {
            if (maxAttempts <= 0) {
                throw new IllegalArgumentException("maxAttempts must be > 0");
            }
            if (baseDelayMs < 0) {
                throw new IllegalArgumentException("baseDelayMs must be >= 0");
            }
            if (multiplier < 1.0) {
                throw new IllegalArgumentException("multiplier must be >= 1.0");
            }
            if (maxDelayMs < baseDelayMs) {
                throw new IllegalArgumentException("maxDelayMs must be >= baseDelayMs");
            }
            if (jitterRatio < 0.0 || jitterRatio > 1.0) {
                throw new IllegalArgumentException("jitterRatio must be in [0.0, 1.0]");
            }
        }

        public static Config defaults() {
            return new Config(3, 100L, 2.0, 2_000L, 0.2);
        }
    }

    private final Config config;

    public RetryPolicy(Config config) {
        this.config = Objects.requireNonNull(config, "config");
    }

    public Config getConfig() {
        return config;
    }

    /**
     * Computes backoff delay in milliseconds after a failed attempt (1-indexed).
     *
     * @param failedAttempt 1 for the first failure, 2 for the second, etc.
     * @param unitSample    deterministic sample in [0.0, 1.0] used to scale jitter.
     */
    public long computeDelayMs(int failedAttempt, double unitSample) {
        if (failedAttempt <= 0) {
            throw new IllegalArgumentException("failedAttempt must be >= 1");
        }
        if (unitSample < 0.0 || unitSample > 1.0) {
            throw new IllegalArgumentException("unitSample must be in [0.0, 1.0]");
        }
        double raw = config.baseDelayMs() * Math.pow(config.multiplier(), failedAttempt - 1);
        long capped = Math.min(config.maxDelayMs(), Math.round(raw));
        if (config.jitterRatio() == 0.0) {
            return capped;
        }
        double factor = 1.0 + (unitSample * 2.0 - 1.0) * config.jitterRatio();
        return Math.max(0L, Math.round(capped * factor));
    }
}
