'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const {
  GCounter,
  PNCounter,
  LWWRegister,
  ORSet,
  LWWMap,
  SyncCluster,
  verifySemilatticeLaws,
} = require('./crdt');

test('GCounter and PNCounter merge across concurrent increments/decrements', () => {
  const c1 = new PNCounter('n1');
  const c2 = new PNCounter('n2');

  const d1 = c1.increment(5);
  const d2 = c2.decrement(2);
  c2.increment(1);

  c1.merge(c2);
  c2.merge(d1).merge(d2);

  assert.equal(c1.value(), 4);
  assert.equal(c2.value(), 4);
  assert.throws(() => c1.increment(-1), /non-negative/);
});

test('LWWRegister resolves equal timestamps deterministically by writerId', () => {
  const rA = new LWWRegister('node-a');
  const rB = new LWWRegister('node-b');

  rA.set('from-a', 10);
  rB.set('from-b', 10);

  const m1 = rA.clone('node-a').merge(rB);
  const m2 = rB.clone('node-b').merge(rA);

  assert.equal(m1.value(), 'from-b');
  assert.equal(m2.value(), 'from-b');
});

test('ORSet preserves add-wins semantics on concurrent add and remove', () => {
  const s1 = new ORSet('r1');
  const s2 = new ORSet('r2');

  const addDelta = s1.add('task-1');
  s2.merge(addDelta);

  // Concurrent remove on r2 and re-add on r1
  const remDelta = s2.remove('task-1');
  const reAddDelta = s1.add('task-1');

  s1.merge(remDelta);
  s2.merge(reAddDelta);

  assert.equal(s1.has('task-1'), true);
  assert.equal(s2.has('task-1'), true);
  assert.deepEqual(s1.values(), ['task-1']);
  assert.deepEqual(s2.values(), ['task-1']);
});

test('LWWMap supports tombstones and out-of-order delta merges', () => {
  const m1 = new LWWMap('m1');
  const m2 = new LWWMap('m2');

  const dSet = m1.set('theme', 'dark', 1);
  const dDel = m2.delete('theme', 2);
  const dStale = m1.set('theme', 'light', 1);

  m1.merge(dDel);
  m2.merge(dSet).merge(dStale);

  assert.equal(m1.has('theme'), false);
  assert.equal(m2.has('theme'), false);
  assert.deepEqual(m1.toObject(), {});
  assert.deepEqual(m2.toObject(), {});
});

test('SyncCluster converges after network partition and heal', () => {
  const cluster = new SyncCluster(['us', 'eu', 'ap']);
  cluster.node('us').addToSet('tags', 'v1');
  cluster.gossipRound();

  cluster.isolate('ap');
  cluster.node('ap').removeFromSet('tags', 'v1');
  cluster.node('ap').addToSet('tags', 'offline-edit');
  cluster.node('us').addToSet('tags', 'v1');
  cluster.node('eu').incrementCounter('views', 10);

  assert.equal(cluster.hasConverged(), false);

  cluster.healAll();
  cluster.gossipRound();

  assert.equal(cluster.hasConverged(), true);
  assert.deepEqual(cluster.node('ap').snapshot().sets.tags, ['offline-edit', 'v1']);
  assert.equal(cluster.node('us').snapshot().counters.views, 10);
});

test('All CRDT types satisfy commutativity, associativity, and idempotency', () => {
  const a = new ORSet('a');
  const b = new ORSet('b');
  const c = new ORSet('c');
  a.add('k1');
  b.merge(a);
  b.remove('k1');
  c.add('k1');
  c.add('k2');

  const laws = verifySemilatticeLaws(a, b, c);
  assert.equal(laws.allPassed, true);
});

test('CLI demo and verify commands output valid JSON and exit 0', () => {
  const cliPath = path.join(__dirname, 'cli.js');
  const demoOut = JSON.parse(
    execFileSync(process.execPath, [cliPath, 'demo', '--json'], { encoding: 'utf8' })
  );
  assert.equal(demoOut.preHealConverged, false);
  assert.equal(demoOut.postHealConverged, true);
  assert.equal(demoOut.convergedState.counters.likes, 8);
  assert.deepEqual(demoOut.convergedState.sets.checklist, [
    'deploy-eu',
    'design-api',
    'offline-sync',
    'write-tests',
  ]);

  const verifyOut = JSON.parse(
    execFileSync(process.execPath, [cliPath, 'verify', '--json'], { encoding: 'utf8' })
  );
  assert.equal(verifyOut.allPassed, true);
});
