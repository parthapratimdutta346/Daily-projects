(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.RateLimiterEngine = factory();
  }
}(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function assertPositiveNumber(value, name) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new RangeError(name + " must be a finite number greater than 0");
    }
  }

  function assertPositiveInteger(value, name) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new RangeError(name + " must be a positive integer");
    }
  }

  function resolveNow(nowMs) {
    return typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  }

  function makeDecision(allowed, limit, remaining, retryAfterMs, metadata) {
    return {
      allowed: Boolean(allowed),
      status: allowed ? 200 : 429,
      limit: limit,
      remaining: Math.max(0, Math.floor(remaining)),
      retryAfterMs: allowed ? 0 : Math.max(1, Math.ceil(retryAfterMs)),
      metadata: metadata || {}
    };
  }

  /**
   * Token Bucket: Allows bursts up to `capacity` while refilling continuously
   * at `refillRatePerSec`.
   */
  class TokenBucket {
    constructor(options) {
      var opts = options || {};
      assertPositiveNumber(opts.capacity, "capacity");
      assertPositiveNumber(opts.refillRatePerSec, "refillRatePerSec");

      this.capacity = opts.capacity;
      this.refillRatePerSec = opts.refillRatePerSec;
      this.tokens = opts.capacity;
      this.lastRefillMs = resolveNow(opts.initialNowMs);
      this.stats = { allowed: 0, rejected: 0 };
    }

    _refill(now) {
      if (now <= this.lastRefillMs) {
        return;
      }
      var elapsedSec = (now - this.lastRefillMs) / 1000;
      this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillRatePerSec);
      this.lastRefillMs = now;
    }

    allow(nowMs, cost) {
      var now = resolveNow(nowMs);
      var tokensNeeded = cost === undefined ? 1 : cost;
      assertPositiveNumber(tokensNeeded, "cost");

      this._refill(now);

      if (this.tokens >= tokensNeeded) {
        this.tokens -= tokensNeeded;
        this.stats.allowed += 1;
        return makeDecision(true, this.capacity, this.tokens, 0, {
          tokens: this.tokens,
          capacity: this.capacity
        });
      }

      this.stats.rejected += 1;
      var deficit = tokensNeeded - this.tokens;
      var retryAfterMs = (deficit / this.refillRatePerSec) * 1000;
      return makeDecision(false, this.capacity, this.tokens, retryAfterMs, {
        tokens: this.tokens,
        capacity: this.capacity
      });
    }

    snapshot(nowMs) {
      this._refill(resolveNow(nowMs));
      return {
        algorithm: "token-bucket",
        fillRatio: this.tokens / this.capacity,
        tokens: Number(this.tokens.toFixed(2)),
        capacity: this.capacity,
        refillRatePerSec: this.refillRatePerSec,
        stats: Object.assign({}, this.stats)
      };
    }

    reset(nowMs) {
      this.tokens = this.capacity;
      this.lastRefillMs = resolveNow(nowMs);
      this.stats = { allowed: 0, rejected: 0 };
    }
  }

  /**
   * Leaky Bucket (Metered Queue): Accepts requests into a bounded bucket of
   * `capacity` that drains steadily at `leakRatePerSec`.
   */
  class LeakyBucket {
    constructor(options) {
      var opts = options || {};
      assertPositiveNumber(opts.capacity, "capacity");
      assertPositiveNumber(opts.leakRatePerSec, "leakRatePerSec");

      this.capacity = opts.capacity;
      this.leakRatePerSec = opts.leakRatePerSec;
      this.water = 0;
      this.lastLeakMs = resolveNow(opts.initialNowMs);
      this.stats = { allowed: 0, rejected: 0 };
    }

    _leak(now) {
      if (now <= this.lastLeakMs) {
        return;
      }
      var elapsedSec = (now - this.lastLeakMs) / 1000;
      this.water = Math.max(0, this.water - elapsedSec * this.leakRatePerSec);
      this.lastLeakMs = now;
    }

    allow(nowMs, volume) {
      var now = resolveNow(nowMs);
      var drop = volume === undefined ? 1 : volume;
      assertPositiveNumber(drop, "volume");

      this._leak(now);

      if (this.water + drop <= this.capacity) {
        this.water += drop;
        this.stats.allowed += 1;
        return makeDecision(true, this.capacity, this.capacity - this.water, 0, {
          queueLevel: this.water,
          capacity: this.capacity
        });
      }

      this.stats.rejected += 1;
      var overflow = this.water + drop - this.capacity;
      var retryAfterMs = (overflow / this.leakRatePerSec) * 1000;
      return makeDecision(false, this.capacity, this.capacity - this.water, retryAfterMs, {
        queueLevel: this.water,
        capacity: this.capacity
      });
    }

    snapshot(nowMs) {
      this._leak(resolveNow(nowMs));
      return {
        algorithm: "leaky-bucket",
        fillRatio: this.water / this.capacity,
        queueLevel: Number(this.water.toFixed(2)),
        capacity: this.capacity,
        leakRatePerSec: this.leakRatePerSec,
        stats: Object.assign({}, this.stats)
      };
    }

    reset(nowMs) {
      this.water = 0;
      this.lastLeakMs = resolveNow(nowMs);
      this.stats = { allowed: 0, rejected: 0 };
    }
  }

  /**
   * Fixed Window Counter: Counts requests per aligned `windowMs` bucket.
   * Simple and low-memory, but susceptible to 2x boundary bursts.
   */
  class FixedWindowCounter {
    constructor(options) {
      var opts = options || {};
      assertPositiveInteger(opts.limit, "limit");
      assertPositiveInteger(opts.windowMs, "windowMs");

      this.limit = opts.limit;
      this.windowMs = opts.windowMs;
      this.currentWindowStart = null;
      this.count = 0;
      this.stats = { allowed: 0, rejected: 0 };
    }

    _syncWindow(now) {
      var windowStart = Math.floor(now / this.windowMs) * this.windowMs;
      if (this.currentWindowStart === null || windowStart !== this.currentWindowStart) {
        this.currentWindowStart = windowStart;
        this.count = 0;
      }
      return windowStart;
    }

    allow(nowMs) {
      var now = resolveNow(nowMs);
      var windowStart = this._syncWindow(now);
      var windowEnd = windowStart + this.windowMs;

      if (this.count < this.limit) {
        this.count += 1;
        this.stats.allowed += 1;
        return makeDecision(true, this.limit, this.limit - this.count, 0, {
          count: this.count,
          windowStart: windowStart,
          windowEnd: windowEnd
        });
      }

      this.stats.rejected += 1;
      var retryAfterMs = Math.max(1, windowEnd - now);
      return makeDecision(false, this.limit, 0, retryAfterMs, {
        count: this.count,
        windowStart: windowStart,
        windowEnd: windowEnd
      });
    }

    snapshot(nowMs) {
      var now = resolveNow(nowMs);
      var windowStart = this._syncWindow(now);
      var windowEnd = windowStart + this.windowMs;
      return {
        algorithm: "fixed-window",
        fillRatio: this.count / this.limit,
        count: this.count,
        limit: this.limit,
        windowMs: this.windowMs,
        resetsInMs: Math.max(0, windowEnd - now),
        stats: Object.assign({}, this.stats)
      };
    }

    reset() {
      this.currentWindowStart = null;
      this.count = 0;
      this.stats = { allowed: 0, rejected: 0 };
    }
  }

  /**
   * Sliding Window Log: Tracks exact accepted timestamps over the trailing
   * `windowMs` interval, eliminating fixed-window boundary spikes.
   */
  class SlidingWindowLog {
    constructor(options) {
      var opts = options || {};
      assertPositiveInteger(opts.limit, "limit");
      assertPositiveInteger(opts.windowMs, "windowMs");

      this.limit = opts.limit;
      this.windowMs = opts.windowMs;
      this.timestamps = [];
      this.stats = { allowed: 0, rejected: 0 };
    }

    _prune(now) {
      var cutoff = now - this.windowMs;
      var firstValid = 0;
      while (firstValid < this.timestamps.length && this.timestamps[firstValid] <= cutoff) {
        firstValid += 1;
      }
      if (firstValid > 0) {
        this.timestamps.splice(0, firstValid);
      }
    }

    allow(nowMs) {
      var now = resolveNow(nowMs);
      this._prune(now);

      if (this.timestamps.length < this.limit) {
        this.timestamps.push(now);
        this.stats.allowed += 1;
        return makeDecision(true, this.limit, this.limit - this.timestamps.length, 0, {
          activeCount: this.timestamps.length,
          oldestTimestamp: this.timestamps[0]
        });
      }

      this.stats.rejected += 1;
      var oldest = this.timestamps[0];
      var retryAfterMs = Math.max(1, oldest + this.windowMs - now);
      return makeDecision(false, this.limit, 0, retryAfterMs, {
        activeCount: this.timestamps.length,
        oldestTimestamp: oldest
      });
    }

    snapshot(nowMs) {
      var now = resolveNow(nowMs);
      this._prune(now);
      var oldest = this.timestamps.length > 0 ? this.timestamps[0] : null;
      return {
        algorithm: "sliding-window",
        fillRatio: this.timestamps.length / this.limit,
        count: this.timestamps.length,
        limit: this.limit,
        windowMs: this.windowMs,
        oldestAgeMs: oldest === null ? 0 : Math.max(0, now - oldest),
        stats: Object.assign({}, this.stats)
      };
    }

    reset() {
      this.timestamps = [];
      this.stats = { allowed: 0, rejected: 0 };
    }
  }

  /**
   * Side-by-side suite evaluating all 4 rate limiters against the same traffic.
   */
  class RateLimiterSuite {
    constructor(config) {
      this.configure(config);
    }

    configure(config) {
      var cfg = config || {};
      var capacity = cfg.capacity !== undefined ? cfg.capacity : 5;
      var ratePerSec = cfg.ratePerSec !== undefined ? cfg.ratePerSec : 2;
      var windowMs = cfg.windowMs !== undefined ? cfg.windowMs : 5000;
      var initialNowMs = resolveNow(cfg.initialNowMs);

      this.config = {
        capacity: capacity,
        ratePerSec: ratePerSec,
        windowMs: windowMs
      };

      this.limiters = {
        tokenBucket: new TokenBucket({
          capacity: capacity,
          refillRatePerSec: ratePerSec,
          initialNowMs: initialNowMs
        }),
        leakyBucket: new LeakyBucket({
          capacity: capacity,
          leakRatePerSec: ratePerSec,
          initialNowMs: initialNowMs
        }),
        fixedWindow: new FixedWindowCounter({
          limit: capacity,
          windowMs: windowMs
        }),
        slidingWindow: new SlidingWindowLog({
          limit: capacity,
          windowMs: windowMs
        })
      };
    }

    sendRequest(nowMs) {
      var now = resolveNow(nowMs);
      return {
        timestamp: now,
        tokenBucket: this.limiters.tokenBucket.allow(now),
        leakyBucket: this.limiters.leakyBucket.allow(now),
        fixedWindow: this.limiters.fixedWindow.allow(now),
        slidingWindow: this.limiters.slidingWindow.allow(now)
      };
    }

    snapshots(nowMs) {
      var now = resolveNow(nowMs);
      return {
        tokenBucket: this.limiters.tokenBucket.snapshot(now),
        leakyBucket: this.limiters.leakyBucket.snapshot(now),
        fixedWindow: this.limiters.fixedWindow.snapshot(now),
        slidingWindow: this.limiters.slidingWindow.snapshot(now)
      };
    }

    reset(nowMs) {
      var now = resolveNow(nowMs);
      this.limiters.tokenBucket.reset(now);
      this.limiters.leakyBucket.reset(now);
      this.limiters.fixedWindow.reset(now);
      this.limiters.slidingWindow.reset(now);
    }
  }

  return {
    TokenBucket: TokenBucket,
    LeakyBucket: LeakyBucket,
    FixedWindowCounter: FixedWindowCounter,
    SlidingWindowLog: SlidingWindowLog,
    RateLimiterSuite: RateLimiterSuite
  };
}));
