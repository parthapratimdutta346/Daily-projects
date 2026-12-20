"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  TokenBucket,
  LeakyBucket,
  FixedWindowCounter,
  SlidingWindowLog,
  RateLimiterSuite
} = require("../src/limiters.js");

test("TokenBucket allows bursts up to capacity and refills linearly", () => {
  const bucket = new TokenBucket({ capacity: 3, refillRatePerSec: 2, initialNowMs: 1000 });

  assert.equal(bucket.allow(1000).allowed, true);
  assert.equal(bucket.allow(1000).allowed, true);
  assert.equal(bucket.allow(1000).allowed, true);

  const rejected = bucket.allow(1000);
  assert.equal(rejected.allowed, false);
  assert.equal(rejected.status, 429);
  assert.equal(rejected.retryAfterMs, 500);

  // After 500ms at 2 tokens/sec, 1 token has refilled
  const recovered = bucket.allow(1500);
  assert.equal(recovered.allowed, true);
  assert.equal(recovered.status, 200);
  assert.equal(bucket.allow(1500).allowed, false);
});

test("LeakyBucket queues up to capacity and drains steadily", () => {
  const bucket = new LeakyBucket({ capacity: 2, leakRatePerSec: 1, initialNowMs: 0 });

  assert.equal(bucket.allow(0).allowed, true);
  assert.equal(bucket.allow(0).allowed, true);

  const overflow = bucket.allow(0);
  assert.equal(overflow.allowed, false);
  assert.equal(overflow.retryAfterMs, 1000);

  // After 1000ms at 1 req/sec, 1 unit has drained
  assert.equal(bucket.allow(1000).allowed, true);
  assert.equal(bucket.allow(1000).allowed, false);
});

test("FixedWindowCounter resets at boundary and exhibits boundary burst behavior", () => {
  const fixed = new FixedWindowCounter({ limit: 3, windowMs: 1000 });

  // 3 requests at the end of window [0, 1000)
  assert.equal(fixed.allow(900).allowed, true);
  assert.equal(fixed.allow(950).allowed, true);
  assert.equal(fixed.allow(990).allowed, true);
  const blocked = fixed.allow(995);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterMs, 5);

  // 3 more requests immediately in new window [1000, 2000) -> 6 in 120ms
  assert.equal(fixed.allow(1000).allowed, true);
  assert.equal(fixed.allow(1010).allowed, true);
  assert.equal(fixed.allow(1020).allowed, true);
  assert.equal(fixed.allow(1030).allowed, false);
});

test("SlidingWindowLog prevents fixed-window boundary bursts", () => {
  const sliding = new SlidingWindowLog({ limit: 3, windowMs: 1000 });

  assert.equal(sliding.allow(900).allowed, true);
  assert.equal(sliding.allow(950).allowed, true);
  assert.equal(sliding.allow(990).allowed, true);

  // Still 3 requests in trailing 1000ms window at t=1050
  const rejected = sliding.allow(1050);
  assert.equal(rejected.allowed, false);
  assert.equal(rejected.retryAfterMs, 850);

  // At t=1900, oldest (900) expires because cutoff = 1900 - 1000 = 900
  const allowed = sliding.allow(1900);
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.remaining, 0);
});

test("RateLimiterSuite compares all 4 algorithms and supports reset", () => {
  const suite = new RateLimiterSuite({
    capacity: 2,
    ratePerSec: 1,
    windowMs: 2000,
    initialNowMs: 5000
  });

  const r1 = suite.sendRequest(5000);
  const r2 = suite.sendRequest(5000);
  const r3 = suite.sendRequest(5000);

  assert.equal(r1.tokenBucket.allowed, true);
  assert.equal(r2.leakyBucket.allowed, true);
  assert.equal(r3.tokenBucket.allowed, false);
  assert.equal(r3.leakyBucket.allowed, false);
  assert.equal(r3.fixedWindow.allowed, false);
  assert.equal(r3.slidingWindow.allowed, false);

  suite.reset(6000);
  const snaps = suite.snapshots(6000);
  assert.equal(snaps.tokenBucket.stats.allowed, 0);
  assert.equal(snaps.slidingWindow.count, 0);
});

test("Invalid configuration throws RangeError", () => {
  assert.throws(() => new TokenBucket({ capacity: 0, refillRatePerSec: 1 }), RangeError);
  assert.throws(() => new LeakyBucket({ capacity: 5, leakRatePerSec: -2 }), RangeError);
  assert.throws(() => new FixedWindowCounter({ limit: 1.5, windowMs: 1000 }), RangeError);
  assert.throws(() => new SlidingWindowLog({ limit: 3, windowMs: 0 }), RangeError);
});
