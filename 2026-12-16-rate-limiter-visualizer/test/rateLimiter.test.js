'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ALGORITHMS,
  createLimiter,
  runSimulation,
  compareAlgorithms,
  generateTrafficPreset
} = require('../src/rateLimiter');

test('Token Bucket consumes tokens, rejects when empty, and refills proportionally', () => {
  const limiter = createLimiter('token-bucket', { capacity: 3, ratePerSec: 1 });

  assert.equal(limiter.evaluate(0).allowed, true);
  assert.equal(limiter.evaluate(100).allowed, true);
  assert.equal(limiter.evaluate(200).allowed, true);

  const rejected = limiter.evaluate(300);
  assert.equal(rejected.allowed, false);
  assert.equal(rejected.status, 429);
  assert.ok(rejected.retryAfterMs > 0);
  assert.equal(rejected.headers['X-RateLimit-Remaining'], '0');
  assert.ok(Number(rejected.headers['Retry-After']) >= 1);

  // After 1.1s at 1 req/s, 1 token has refilled
  const refilled = limiter.evaluate(1400);
  assert.equal(refilled.allowed, true);
  assert.equal(refilled.status, 200);
});

test('Leaky Bucket enforces capacity and drains smoothly over time', () => {
  const limiter = createLimiter('leaky-bucket', { capacity: 2, ratePerSec: 1 });

  assert.equal(limiter.evaluate(0).allowed, true);
  assert.equal(limiter.evaluate(50).allowed, true);

  const overflow = limiter.evaluate(100);
  assert.equal(overflow.allowed, false);
  assert.equal(overflow.status, 429);

  // After 1.05s at 1 req/s drain, 1 slot opens
  const afterDrain = limiter.evaluate(1150);
  assert.equal(afterDrain.allowed, true);
});

test('Fixed Window allows boundary spike across window edge while Sliding Window blocks it', () => {
  const config = { limit: 4, windowSec: 5, ratePerSec: 0.8 };
  const trace = generateTrafficPreset('boundary-spike', config);

  const fixed = runSimulation('fixed-window', config, trace);
  const sliding = runSimulation('sliding-window', config, trace);

  assert.equal(fixed.summary.boundarySpikeDetected, true);
  assert.ok(fixed.summary.peakRollingAllowed > config.limit);

  assert.equal(sliding.summary.boundarySpikeDetected, false);
  assert.ok(sliding.summary.peakRollingAllowed <= config.limit);
});

test('compareAlgorithms evaluates all four algorithms consistently on the same trace', () => {
  const config = { limit: 5, windowSec: 5, ratePerSec: 1 };
  const trace = generateTrafficPreset('flash-crowd', config);
  const results = compareAlgorithms(config, trace);

  assert.equal(results.length, Object.keys(ALGORITHMS).length);
  for (const res of results) {
    assert.equal(res.events.length, trace.length);
    assert.equal(res.summary.allowed + res.summary.rejected, trace.length);
    assert.ok(res.summary.allowRate >= 0 && res.summary.allowRate <= 100);
  }
});

test('Sliding Window evicts expired entries accurately at exact boundary', () => {
  const limiter = createLimiter('sliding-window', { limit: 2, windowSec: 4 });
  assert.equal(limiter.evaluate(1000).allowed, true);
  assert.equal(limiter.evaluate(2000).allowed, true);
  assert.equal(limiter.evaluate(3500).allowed, false);

  // At t=5000, request at t=1000 (5000 - 4000 = 1000) has expired
  const atBoundary = limiter.evaluate(5000);
  assert.equal(atBoundary.allowed, true);
  assert.equal(atBoundary.remaining, 0);
});
