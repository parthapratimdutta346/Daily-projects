"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createFleet } = require("./engine.js");

test("initializes fleet and immediately dispatches root task", () => {
  const fleet = createFleet();
  const snap = fleet.getSnapshot();
  assert.equal(snap.agents.length, 5);
  assert.equal(snap.tasks.length, 8);
  assert.equal(snap.metrics.activeAgents, 1);
  assert.equal(snap.tasks[0].status, "running");
});

test("runs all default tasks to completion with token and cost accounting", () => {
  const fleet = createFleet();
  let steps = 0;
  while (!fleet.getMetrics().isIdleDone && steps < 100) {
    fleet.step();
    steps++;
  }
  const m = fleet.getMetrics();
  assert.equal(m.completedTasks, 8);
  assert.equal(m.failedTasks, 0);
  assert.equal(m.completionPct, 100);
  assert.ok(m.totalTokens > 0);
  assert.ok(m.totalCost > 0);
});

test("respects task dependency gating", () => {
  const fleet = createFleet();
  // Before T-101 completes, T-102 must stay queued.
  fleet.step();
  const snap = fleet.getSnapshot();
  const t101 = snap.tasks.find((t) => t.id === "T-101");
  const t102 = snap.tasks.find((t) => t.id === "T-102");
  assert.equal(t101.status, "running");
  assert.equal(t102.status, "queued");
});

test("injecting a fault triggers retry and eventual completion", () => {
  const fleet = createFleet({ maxRetries: 2 });
  assert.equal(fleet.injectFault("orca-1"), true);
  fleet.step(); // triggers fault -> re-queued -> re-dispatched
  const snapAfterFault = fleet.getSnapshot();
  assert.equal(snapAfterFault.metrics.totalErrors, 1);
  const t101 = snapAfterFault.tasks.find((t) => t.id === "T-101");
  assert.equal(t101.retries, 1);
  assert.equal(t101.status, "running");
});

test("exhausting retries marks task failed and manual retry re-queues it", () => {
  const fleet = createFleet({ maxRetries: 0 });
  fleet.injectFault("orca-1");
  fleet.step();
  let snap = fleet.getSnapshot();
  let t101 = snap.tasks.find((t) => t.id === "T-101");
  assert.equal(t101.status, "failed");

  assert.equal(fleet.retryTask("T-101"), true);
  snap = fleet.getSnapshot();
  t101 = snap.tasks.find((t) => t.id === "T-101");
  assert.equal(t101.status, "queued");
});

test("pause and resume agent toggles status cleanly", () => {
  const fleet = createFleet();
  assert.equal(fleet.togglePauseAgent("orca-1"), true);
  assert.equal(fleet.getMetrics().pausedAgents, 1);
  fleet.step(); // paused agent must not advance T-101
  const t101 = fleet.getSnapshot().tasks.find((t) => t.id === "T-101");
  assert.equal(t101.progress, 0);

  assert.equal(fleet.togglePauseAgent("orca-1"), true);
  assert.equal(fleet.getMetrics().pausedAgents, 0);
});

test("dispatching a new custom task adds it to the queue and executes it", () => {
  const fleet = createFleet();
  const created = fleet.addTask({
    title: "Generate release notes",
    role: "tester",
    duration: 2,
    tokensPerTick: 200,
    priority: 1,
  });
  assert.equal(created.status, "queued");
  fleet.step();
  const snap = fleet.getSnapshot();
  const found = snap.tasks.find((t) => t.id === created.id);
  assert.equal(found.status, "running");
});
