'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Rect, Quadtree, createRng, generatePreset } = require('./quadtree');

function bruteForceRect(points, rect) {
  return points.filter((p) => rect.contains(p.x, p.y));
}

function bruteForceCircle(points, cx, cy, r) {
  const rSq = r * r + 1e-9;
  return points.filter((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    return dx * dx + dy * dy <= rSq;
  });
}

function bruteForceKNN(points, px, py, k) {
  return [...points]
    .map((p) => {
      const dx = p.x - px;
      const dy = p.y - py;
      return { point: p, distSq: dx * dx + dy * dy };
    })
    .sort((a, b) => a.distSq - b.distSq)
    .slice(0, k);
}

test('inserts points, subdivides on capacity overflow, and satisfies invariants', () => {
  const qt = new Quadtree(new Rect(0, 0, 1000, 1000), { capacity: 4, maxDepth: 8 });
  const points = generatePreset('clustered-cities', qt.bounds, 180, 101);

  for (const pt of points) {
    const res = qt.insert(pt);
    assert.equal(res.inserted, true);
  }

  assert.equal(qt.size, 180);
  const inv = qt.validateInvariants();
  assert.equal(inv.ok, true, inv.violations.join('; '));

  const stats = qt.getStats();
  assert.ok(stats.internalNodes > 0, 'Expected quadtree to subdivide');
  assert.ok(stats.leafNodes >= 4);
  assert.ok(stats.maxDepth <= 8);
});

test('enforces bounds and maxDepth when duplicate coordinates exceed capacity', () => {
  const qt = new Quadtree(new Rect(0, 0, 100, 100), { capacity: 2, maxDepth: 4 });
  const out = qt.insert({ x: 150, y: 50 });
  assert.equal(out.inserted, false);
  assert.equal(out.reason, 'out_of_bounds');

  for (let i = 0; i < 8; i += 1) {
    assert.equal(qt.insert({ x: 25, y: 25 }).inserted, true);
  }

  assert.equal(qt.size, 8);
  const inv = qt.validateInvariants();
  assert.equal(inv.ok, true, inv.violations.join('; '));
  assert.equal(qt.getStats().maxDepth, 4);
});

test('queryRect matches brute-force scan across randomized bounding boxes', () => {
  const qt = new Quadtree(new Rect(0, 0, 800, 600), { capacity: 4, maxDepth: 9 });
  const pts = generatePreset('galaxy-spiral', qt.bounds, 240, 2027);
  for (const pt of pts) qt.insert(pt);

  const all = qt.getAllPoints();
  const rng = createRng(777);

  for (let i = 0; i < 25; i += 1) {
    const x = rng() * 650;
    const y = rng() * 450;
    const w = 30 + rng() * 250;
    const h = 30 + rng() * 200;
    const rect = new Rect(x, y, w, h);

    const qtRes = qt.queryRect(rect);
    const bfRes = bruteForceRect(all, rect);

    const qtIds = qtRes.points.map((p) => p.id).sort();
    const bfIds = bfRes.map((p) => p.id).sort();
    assert.deepEqual(qtIds, bfIds);
    assert.ok(qtRes.visitedNodeIds.length >= 1);
  }
});

test('queryCircle matches brute-force scan across randomized circles', () => {
  const qt = new Quadtree(new Rect(0, 0, 800, 600), { capacity: 3, maxDepth: 10 });
  const pts = generatePreset('diagonal-corridor', qt.bounds, 220, 888);
  for (const pt of pts) qt.insert(pt);

  const all = qt.getAllPoints();
  const rng = createRng(999);

  for (let i = 0; i < 25; i += 1) {
    const cx = rng() * 800;
    const cy = rng() * 600;
    const r = 15 + rng() * 180;

    const qtRes = qt.queryCircle(cx, cy, r);
    const bfRes = bruteForceCircle(all, cx, cy, r);

    const qtIds = qtRes.points.map((p) => p.id).sort();
    const bfIds = bfRes.map((p) => p.id).sort();
    assert.deepEqual(qtIds, bfIds);
  }
});

test('best-first queryKNN matches brute-force distances and prunes distant subtrees', () => {
  const qt = new Quadtree(new Rect(0, 0, 1000, 1000), { capacity: 4, maxDepth: 10 });
  const pts = generatePreset('uniform-random', qt.bounds, 400, 4242);
  for (const pt of pts) qt.insert(pt);

  const all = qt.getAllPoints();
  const rng = createRng(555);

  for (const k of [1, 3, 5, 12, 450]) {
    const px = rng() * 1000;
    const py = rng() * 1000;
    const qtRes = qt.queryKNN(px, py, k);
    const bfRes = bruteForceKNN(all, px, py, k);

    assert.equal(qtRes.results.length, bfRes.length);
    for (let i = 0; i < bfRes.length; i += 1) {
      assert.ok(
        Math.abs(qtRes.results[i].distSq - bfRes[i].distSq) < 1e-6,
        `Mismatch at neighbor ${i} for k=${k}`
      );
    }
    if (k <= 5) {
      assert.ok(
        qtRes.pointChecks < qtRes.bruteForceChecks,
        `Expected branch-and-bound k-NN pruning (${qtRes.pointChecks} < ${qtRes.bruteForceChecks})`
      );
    }
  }
});

test('removePoint deletes target point and collapses empty quadrants', () => {
  const qt = new Quadtree(new Rect(0, 0, 400, 400), { capacity: 2, maxDepth: 6 });
  const insertedIds = [];
  const coords = [
    [50, 50],
    [350, 50],
    [50, 350],
    [350, 350],
    [60, 60],
    [70, 70],
  ];
  for (const [x, y] of coords) {
    insertedIds.push(qt.insert({ x, y }).point.id);
  }

  assert.ok(qt.getStats().totalNodes > 1);

  for (const id of insertedIds.slice(0, 4)) {
    const rem = qt.removePoint(id);
    assert.equal(rem.found, true);
  }

  assert.equal(qt.size, 2);
  assert.equal(qt.getStats().totalNodes, 1, 'Expected tree to collapse back to root leaf');
  assert.equal(qt.validateInvariants().ok, true);
});

test('findCollisions detects all close pairs matching O(N^2) baseline', () => {
  const qt = new Quadtree(new Rect(0, 0, 500, 500), { capacity: 4, maxDepth: 8 });
  const pts = generatePreset('clustered-cities', qt.bounds, 100, 321);
  for (const pt of pts) qt.insert(pt);

  const radius = 18;
  const qtCollisions = qt.findCollisions(radius);

  const all = qt.getAllPoints();
  const expectedKeys = new Set();
  for (let i = 0; i < all.length; i += 1) {
    for (let j = i + 1; j < all.length; j += 1) {
      const dx = all[i].x - all[j].x;
      const dy = all[i].y - all[j].y;
      if (dx * dx + dy * dy <= radius * radius + 1e-9) {
        const a = all[i].id;
        const b = all[j].id;
        expectedKeys.add(a < b ? `${a}|${b}` : `${b}|${a}`);
      }
    }
  }

  const actualKeys = new Set(
    qtCollisions.pairs.map(([a, b]) => (a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`))
  );
  assert.deepEqual(actualKeys, expectedKeys);
});
