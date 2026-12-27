'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { BPlusTree } = require('./bplus_tree');

test('inserts keys, triggers multi-level splits, and preserves sorted leaf chain', () => {
  const tree = new BPlusTree(4);
  const keys = [10, 20, 5, 15, 30, 40, 35, 50, 25, 1, 8, 60, 70];
  for (const k of keys) {
    tree.insert(k, `v_${k}`);
  }

  const inv = tree.validateInvariants();
  assert.equal(inv.ok, true, inv.violations.join('; '));
  assert.equal(tree.size, keys.length);

  for (const k of keys) {
    const res = tree.search(k);
    assert.equal(res.found, true);
    assert.equal(res.value, `v_${k}`);
  }
  assert.equal(tree.search(999).found, false);

  const entries = tree.getAllEntries().map((e) => e.key);
  assert.deepEqual(entries, [...keys].sort((a, b) => a - b));
});

test('supports linked-leaf range queries', () => {
  const tree = new BPlusTree(3);
  for (let i = 1; i <= 20; i += 1) {
    tree.insert(i * 3, `r${i}`);
  }
  const range = tree.rangeQuery(10, 25);
  assert.deepEqual(
    range.results.map((r) => r.key),
    [12, 15, 18, 21, 24]
  );
  assert.equal(tree.validateInvariants().ok, true);
});

test('handles deletions with borrow, merge, and root collapse while keeping invariants', () => {
  const tree = new BPlusTree(4);
  const keys = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60];
  for (const k of keys) {
    tree.insert(k, `v_${k}`);
  }

  // Delete in mixed order to trigger both sibling borrowing and merging
  for (const k of [20, 25, 30, 5, 10, 60, 55, 50, 15]) {
    const del = tree.delete(k);
    assert.equal(del.deleted, true);
    const inv = tree.validateInvariants();
    assert.equal(inv.ok, true, `after deleting ${k}: ${inv.violations.join('; ')}`);
  }

  assert.deepEqual(
    tree.getAllEntries().map((e) => e.key),
    [35, 40, 45]
  );
  assert.equal(tree.delete(999).deleted, false);
});

test('maintains B+ Tree invariants under randomized insert/delete workload across orders 3..6', () => {
  let state = 1234567;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };

  for (const order of [3, 4, 5, 6]) {
    const tree = new BPlusTree(order);
    const model = new Map();

    for (let step = 0; step < 200; step += 1) {
      const k = Math.floor(rand() * 80) + 1;
      if (rand() < 0.68 || model.size < 5) {
        tree.insert(k, `v_${k}`);
        model.set(k, `v_${k}`);
      } else {
        const res = tree.delete(k);
        assert.equal(res.deleted, model.has(k));
        model.delete(k);
      }

      const inv = tree.validateInvariants();
      assert.equal(inv.ok, true, `order=${order} step=${step}: ${inv.violations.join('; ')}`);
    }

    const expected = [...model.keys()].sort((a, b) => a - b);
    assert.deepEqual(
      tree.getAllEntries().map((e) => e.key),
      expected
    );
  }
});
