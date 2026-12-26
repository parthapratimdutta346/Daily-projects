'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { RaftCluster, Role } = require('./raft');

test('elects a single leader in a healthy 5-node cluster', () => {
  const cluster = new RaftCluster({ nodeCount: 5, seed: 101 });
  const leader = cluster.waitForLeader(100);

  assert.ok(leader, 'expected a leader to be elected');
  assert.equal(leader.role, Role.LEADER);
  assert.equal(cluster.getLeaders().length, 1);
  assert.equal(cluster.verifyInvariants().ok, true);
});

test('replicates and applies commands in identical order across all nodes', () => {
  const cluster = new RaftCluster({ nodeCount: 3, seed: 7 });
  const leader = cluster.waitForLeader(80);
  assert.ok(leader);

  assert.equal(cluster.submitCommand('SET service auth').ok, true);
  assert.equal(cluster.submitCommand('SET port 8080').ok, true);
  assert.equal(cluster.submitCommand('SET port 9090').ok, true);
  assert.equal(cluster.submitCommand('DEL service').ok, true);
  cluster.runTicks(20);

  const snap = cluster.snapshot();
  for (const node of snap.nodes) {
    assert.equal(node.commitIndex, 4);
    assert.equal(node.lastApplied, 4);
    assert.deepEqual(node.stateMachine, { port: '9090' });
  }
  assert.equal(cluster.verifyInvariants().ok, true);
});

test('minority partition cannot commit while majority elects new leader and reconciles on heal', () => {
  const cluster = new RaftCluster({ nodeCount: 5, seed: 20261226 });
  const leader1 = cluster.waitForLeader(100);
  assert.ok(leader1);

  assert.equal(cluster.submitCommand('SET phase initial').ok, true);
  cluster.runTicks(15);

  const minority = [leader1.id, cluster.nodeIds.find((id) => id !== leader1.id)];
  const majority = cluster.nodeIds.filter((id) => !minority.includes(id));

  cluster.partition(minority, majority);

  // Minority leader accepts append into its local log, but cannot reach quorum
  const staleAppend = cluster.submitCommand('SET stale true', leader1.id);
  assert.equal(staleAppend.ok, true);
  cluster.runTicks(15);
  assert.equal(leader1.commitIndex, 1, 'minority leader must not advance commitIndex');

  // Majority elects a new leader at a higher term and commits new commands
  const leader2 = cluster.waitForLeader(100, majority);
  assert.ok(leader2);
  assert.ok(leader2.currentTerm > leader1.currentTerm);

  assert.equal(cluster.submitCommand('SET phase failover', leader2.id).ok, true);
  assert.equal(cluster.submitCommand('SET owner majority', leader2.id).ok, true);
  cluster.runTicks(20);

  for (const id of majority) {
    const n = cluster.nodes.get(id);
    assert.equal(n.commitIndex, 3);
    assert.deepEqual(n.stateMachine, { phase: 'failover', owner: 'majority' });
  }

  // Heal partition: minority's uncommitted entry at index 2 is overwritten by majority's committed log
  cluster.heal();
  cluster.runTicks(30);

  const inv = cluster.verifyInvariants();
  assert.equal(inv.ok, true, inv.violations.join('; '));

  for (const node of cluster.snapshot().nodes) {
    assert.equal(node.commitIndex, 3);
    assert.deepEqual(node.stateMachine, { phase: 'failover', owner: 'majority' });
  }
});

test('crashed node catches up missed entries after revival', () => {
  const cluster = new RaftCluster({ nodeCount: 3, seed: 55 });
  const leader = cluster.waitForLeader(80);
  assert.ok(leader);

  const followerId = cluster.nodeIds.find((id) => id !== leader.id);
  cluster.killNode(followerId);

  cluster.submitCommand('SET a 1');
  cluster.submitCommand('SET b 2');
  cluster.runTicks(20);

  const deadFollower = cluster.nodes.get(followerId);
  assert.equal(deadFollower.lastApplied, 0);

  cluster.reviveNode(followerId);
  cluster.runTicks(25);

  assert.equal(deadFollower.commitIndex, 2);
  assert.equal(deadFollower.lastApplied, 2);
  assert.deepEqual(deadFollower.stateMachine, { a: '1', b: '2' });
  assert.equal(cluster.verifyInvariants().ok, true);
});

test('up-to-date log rule prevents node with stale log from winning election', () => {
  const cluster = new RaftCluster({ nodeCount: 3, seed: 88 });
  const n1 = cluster.nodes.get('n1');
  const n2 = cluster.nodes.get('n2');
  const n3 = cluster.nodes.get('n3');

  // Give n2 and n3 a newer log entry in term 2 while n1 is stuck at term 1
  n1.currentTerm = 1;
  n1.log.push({ term: 1, command: 'SET x old', index: 1 });

  n2.currentTerm = 2;
  n2.log.push({ term: 2, command: 'SET x new', index: 1 });

  n3.currentTerm = 2;
  n3.log.push({ term: 2, command: 'SET x new', index: 1 });

  // n1 asks n2 for a vote at term 3, but n1's lastLogTerm (1) < n2's lastLogTerm (2)
  const resp = n2.handleMessage(
    {
      type: 'RequestVote',
      from: 'n1',
      to: 'n2',
      term: 3,
      candidateId: 'n1',
      lastLogIndex: 1,
      lastLogTerm: 1,
    },
    () => {}
  )[0];

  assert.equal(resp.voteGranted, false);
});

test('maintains election and state-machine invariants under packet drop and partitions across multiple seeds', () => {
  for (const seed of [3, 11, 29, 77, 1337]) {
    const cluster = new RaftCluster({ nodeCount: 5, seed, dropRate: 0.1 });
    cluster.waitForLeader(100);
    cluster.submitCommand('SET seed ' + seed);
    cluster.runTicks(20);

    cluster.partition(['n1', 'n2'], ['n3', 'n4', 'n5']);
    cluster.waitForLeader(100, ['n3', 'n4', 'n5']);
    const majLeader = cluster.getLeader(['n3', 'n4', 'n5']);
    if (majLeader) {
      cluster.submitCommand('SET step partitioned', majLeader.id);
    }
    cluster.runTicks(25);

    cluster.heal();
    cluster.runTicks(35);

    const inv = cluster.verifyInvariants();
    assert.equal(inv.ok, true, `seed ${seed} failed: ${inv.violations.join('; ')}`);
  }
});
