(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RateLimiterEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ALGORITHMS = {
    'token-bucket': {
      id: 'token-bucket',
      name: 'Token Bucket',
      summary: 'Allows controlled bursts up to bucket capacity while enforcing a steady average refill rate.'
    },
    'leaky-bucket': {
      id: 'leaky-bucket',
      name: 'Leaky Bucket',
      summary: 'Smooths bursts by queuing up to capacity and draining at a constant outflow rate.'
    },
    'fixed-window': {
      id: 'fixed-window',
      name: 'Fixed Window Counter',
      summary: 'Simple per-interval counter, vulnerable to 2x boundary spikes across adjacent windows.'
    },
    'sliding-window': {
      id: 'sliding-window',
      name: 'Sliding Window Log',
      summary: 'Tracks exact request timestamps over a rolling interval to eliminate boundary bursts.'
    }
  };

  function toPositiveNumber(value, fallback, allowZero) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    if (allowZero ? num < 0 : num <= 0) return fallback;
    return num;
  }

  function buildHeaders(limit, remaining, resetMs, retryAfterMs, allowed) {
    const resetSec = Math.max(0, Math.ceil(resetMs / 1000));
    const headers = {
      'X-RateLimit-Limit': String(limit),
      'X-RateLimit-Remaining': String(Math.max(0, remaining)),
      'X-RateLimit-Reset': String(resetSec)
    };
    if (!allowed) {
      headers['Retry-After'] = String(Math.max(1, Math.ceil(retryAfterMs / 1000)));
    }
    return headers;
  }

  class TokenBucketLimiter {
    constructor(config = {}) {
      this.capacity = Math.floor(toPositiveNumber(config.capacity ?? config.limit, 5));
      const windowSec = toPositiveNumber(config.windowSec, 5);
      const defaultRate = this.capacity / windowSec;
      this.refillPerSec = toPositiveNumber(config.ratePerSec, defaultRate);
      this.tokens = this.capacity;
      this.lastRefillMs = null;
    }

    evaluate(tsMs) {
      const t = toPositiveNumber(tsMs, 0, true);
      if (this.lastRefillMs === null) {
        this.lastRefillMs = t;
      } else if (t > this.lastRefillMs) {
        const elapsedSec = (t - this.lastRefillMs) / 1000;
        this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSec);
        this.lastRefillMs = t;
      }

      const allowed = this.tokens >= 1 - 1e-9;
      if (allowed) {
        this.tokens = Math.max(0, this.tokens - 1);
      }

      const remaining = Math.floor(this.tokens + 1e-9);
      const retryAfterMs = allowed
        ? 0
        : Math.ceil(((1 - this.tokens) / this.refillPerSec) * 1000);
      const resetMs = Math.ceil(((this.capacity - this.tokens) / this.refillPerSec) * 1000);
      const fillRatio = this.capacity > 0 ? Math.min(1, Math.max(0, 1 - this.tokens / this.capacity)) : 1;

      return {
        allowed,
        status: allowed ? 200 : 429,
        tsMs: t,
        remaining,
        limit: this.capacity,
        resetMs,
        retryAfterMs,
        fillRatio,
        bucketTokens: Number(this.tokens.toFixed(2)),
        headers: buildHeaders(this.capacity, remaining, resetMs, retryAfterMs, allowed),
        detail: allowed
          ? `Consumed 1 token (${this.tokens.toFixed(2)}/${this.capacity} left)`
          : `Empty bucket (${this.tokens.toFixed(2)} tokens); retry in ${retryAfterMs}ms`
      };
    }
  }

  class LeakyBucketLimiter {
    constructor(config = {}) {
      this.capacity = Math.floor(toPositiveNumber(config.capacity ?? config.limit, 5));
      const windowSec = toPositiveNumber(config.windowSec, 5);
      const defaultRate = this.capacity / windowSec;
      this.drainPerSec = toPositiveNumber(config.ratePerSec, defaultRate);
      this.level = 0;
      this.lastDrainMs = null;
    }

    evaluate(tsMs) {
      const t = toPositiveNumber(tsMs, 0, true);
      if (this.lastDrainMs === null) {
        this.lastDrainMs = t;
      } else if (t > this.lastDrainMs) {
        const elapsedSec = (t - this.lastDrainMs) / 1000;
        this.level = Math.max(0, this.level - elapsedSec * this.drainPerSec);
        this.lastDrainMs = t;
      }

      const allowed = this.level + 1 <= this.capacity + 1e-9;
      if (allowed) {
        this.level = Math.min(this.capacity, this.level + 1);
      }

      const remaining = Math.max(0, Math.floor(this.capacity - this.level + 1e-9));
      const retryAfterMs = allowed
        ? 0
        : Math.ceil(((this.level + 1 - this.capacity) / this.drainPerSec) * 1000);
      const resetMs = Math.ceil((this.level / this.drainPerSec) * 1000);
      const fillRatio = this.capacity > 0 ? Math.min(1, Math.max(0, this.level / this.capacity)) : 1;

      return {
        allowed,
        status: allowed ? 200 : 429,
        tsMs: t,
        remaining,
        limit: this.capacity,
        resetMs,
        retryAfterMs,
        fillRatio,
        queueLevel: Number(this.level.toFixed(2)),
        headers: buildHeaders(this.capacity, remaining, resetMs, retryAfterMs, allowed),
        detail: allowed
          ? `Queued (${this.level.toFixed(2)}/${this.capacity} filled)`
          : `Queue full (${this.level.toFixed(2)}/${this.capacity}); retry in ${retryAfterMs}ms`
      };
    }
  }

  class FixedWindowLimiter {
    constructor(config = {}) {
      this.limit = Math.floor(toPositiveNumber(config.limit ?? config.capacity, 5));
      this.windowMs = Math.round(toPositiveNumber(config.windowSec, 5) * 1000);
      this.windowStartMs = null;
      this.count = 0;
    }

    evaluate(tsMs) {
      const t = toPositiveNumber(tsMs, 0, true);
      const alignedStart = Math.floor(t / this.windowMs) * this.windowMs;
      if (this.windowStartMs !== alignedStart) {
        this.windowStartMs = alignedStart;
        this.count = 0;
      }

      const allowed = this.count < this.limit;
      if (allowed) {
        this.count += 1;
      }

      const remaining = Math.max(0, this.limit - this.count);
      const resetMs = Math.max(0, this.windowStartMs + this.windowMs - t);
      const retryAfterMs = allowed ? 0 : Math.max(1, resetMs);
      const fillRatio = this.limit > 0 ? Math.min(1, this.count / this.limit) : 1;

      return {
        allowed,
        status: allowed ? 200 : 429,
        tsMs: t,
        remaining,
        limit: this.limit,
        resetMs,
        retryAfterMs,
        fillRatio,
        windowStartMs: this.windowStartMs,
        headers: buildHeaders(this.limit, remaining, resetMs, retryAfterMs, allowed),
        detail: allowed
          ? `Window [${this.windowStartMs}..${this.windowStartMs + this.windowMs}ms]: ${this.count}/${this.limit}`
          : `Window limit ${this.limit} reached; resets in ${resetMs}ms`
      };
    }
  }

  class SlidingWindowLogLimiter {
    constructor(config = {}) {
      this.limit = Math.floor(toPositiveNumber(config.limit ?? config.capacity, 5));
      this.windowMs = Math.round(toPositiveNumber(config.windowSec, 5) * 1000);
      this.log = [];
    }

    evaluate(tsMs) {
      const t = toPositiveNumber(tsMs, 0, true);
      const cutoff = t - this.windowMs;
      while (this.log.length > 0 && this.log[0] <= cutoff) {
        this.log.shift();
      }

      const allowed = this.log.length < this.limit;
      if (allowed) {
        this.log.push(t);
      }

      const remaining = Math.max(0, this.limit - this.log.length);
      const oldest = this.log.length > 0 ? this.log[0] : t;
      const resetMs = this.log.length > 0 ? Math.max(0, oldest + this.windowMs - t) : 0;
      const retryAfterMs = allowed ? 0 : Math.max(1, resetMs);
      const fillRatio = this.limit > 0 ? Math.min(1, this.log.length / this.limit) : 1;

      return {
        allowed,
        status: allowed ? 200 : 429,
        tsMs: t,
        remaining,
        limit: this.limit,
        resetMs,
        retryAfterMs,
        fillRatio,
        activeInWindow: this.log.length,
        headers: buildHeaders(this.limit, remaining, resetMs, retryAfterMs, allowed),
        detail: allowed
          ? `Rolling window: ${this.log.length}/${this.limit} active requests`
          : `Rolling window full (${this.limit}); oldest expires in ${retryAfterMs}ms`
      };
    }
  }

  function createLimiter(algorithm, config = {}) {
    switch (algorithm) {
      case 'token-bucket':
        return new TokenBucketLimiter(config);
      case 'leaky-bucket':
        return new LeakyBucketLimiter(config);
      case 'fixed-window':
        return new FixedWindowLimiter(config);
      case 'sliding-window':
        return new SlidingWindowLogLimiter(config);
      default:
        throw new Error(`Unsupported rate limiter algorithm: ${algorithm}`);
    }
  }

  function computePeakRollingCount(allowedTimestamps, windowMs) {
    let peak = 0;
    let left = 0;
    for (let right = 0; right < allowedTimestamps.length; right += 1) {
      while (allowedTimestamps[right] - allowedTimestamps[left] >= windowMs) {
        left += 1;
      }
      peak = Math.max(peak, right - left + 1);
    }
    return peak;
  }

  function runSimulation(algorithm, config = {}, timestamps = []) {
    const sorted = [...timestamps]
      .map((ts) => Number(ts))
      .filter((ts) => Number.isFinite(ts) && ts >= 0)
      .sort((a, b) => a - b);

    const limiter = createLimiter(algorithm, config);
    const events = [];
    const allowedTs = [];
    let allowedCount = 0;
    let rejectedCount = 0;

    for (let i = 0; i < sorted.length; i += 1) {
      const result = limiter.evaluate(sorted[i]);
      events.push({ id: i + 1, ...result });
      if (result.allowed) {
        allowedCount += 1;
        allowedTs.push(result.tsMs);
      } else {
        rejectedCount += 1;
      }
    }

    const windowMs = Math.round(toPositiveNumber(config.windowSec, 5) * 1000);
    const total = events.length;
    const allowRate = total > 0 ? Number(((allowedCount / total) * 100).toFixed(1)) : 0;
    const peakRollingAllowed = computePeakRollingCount(allowedTs, windowMs);
    const limit = Math.floor(toPositiveNumber(config.limit ?? config.capacity, 5));

    return {
      algorithm,
      meta: ALGORITHMS[algorithm],
      config: {
        limit,
        capacity: Math.floor(toPositiveNumber(config.capacity ?? config.limit, limit)),
        windowSec: toPositiveNumber(config.windowSec, 5),
        ratePerSec: toPositiveNumber(
          config.ratePerSec,
          limit / toPositiveNumber(config.windowSec, 5)
        )
      },
      events,
      summary: {
        total,
        allowed: allowedCount,
        rejected: rejectedCount,
        allowRate,
        peakRollingAllowed,
        boundarySpikeDetected: peakRollingAllowed > limit
      }
    };
  }

  function compareAlgorithms(config = {}, timestamps = []) {
    return Object.keys(ALGORITHMS).map((algId) => runSimulation(algId, config, timestamps));
  }

  function generateTrafficPreset(presetName, options = {}) {
    const limit = Math.floor(toPositiveNumber(options.limit, 5));
    const windowMs = Math.round(toPositiveNumber(options.windowSec, 5) * 1000);
    const timestamps = [];

    switch (presetName) {
      case 'steady': {
        const count = Math.max(8, limit * 3);
        const step = Math.round((windowMs * 2.2) / count);
        for (let i = 0; i < count; i += 1) {
          timestamps.push(i * step + 150);
        }
        return timestamps;
      }
      case 'boundary-spike': {
        const preWindowStart = Math.max(200, windowMs - Math.min(800, limit * 120));
        const preStep = Math.max(40, Math.floor((windowMs - preWindowStart - 40) / Math.max(1, limit)));
        for (let i = 0; i < limit; i += 1) {
          timestamps.push(preWindowStart + i * preStep);
        }
        for (let i = 0; i < limit; i += 1) {
          timestamps.push(windowMs + 40 + i * 60);
        }
        timestamps.push(windowMs + Math.round(windowMs * 0.55));
        timestamps.push(windowMs * 2 + 250);
        return timestamps;
      }
      case 'flash-crowd': {
        const burstSize = limit * 2 + 2;
        for (let i = 0; i < burstSize; i += 1) {
          timestamps.push(200 + i * 65);
        }
        const recoveryStart = 200 + burstSize * 65 + Math.round(windowMs * 0.9);
        for (let i = 0; i < limit; i += 1) {
          timestamps.push(recoveryStart + i * 250);
        }
        return timestamps;
      }
      case 'periodic-bursts': {
        const burstCount = Math.max(3, Math.ceil(limit * 0.9));
        for (let wave = 0; wave < 3; wave += 1) {
          const base = 250 + wave * Math.round(windowMs * 0.85);
          for (let i = 0; i < burstCount; i += 1) {
            timestamps.push(base + i * 90);
          }
        }
        return timestamps;
      }
      default:
        throw new Error(`Unknown traffic preset: ${presetName}`);
    }
  }

  return {
    ALGORITHMS,
    TokenBucketLimiter,
    LeakyBucketLimiter,
    FixedWindowLimiter,
    SlidingWindowLogLimiter,
    createLimiter,
    runSimulation,
    compareAlgorithms,
    generateTrafficPreset
  };
});
