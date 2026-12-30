#!/usr/bin/env node
'use strict';

const {
  GCounter,
  PNCounter,
  LWWRegister,
  ORSet,
  LWWMap,
  SyncCluster,
  verifySemilatticeLaws,
} = require('./crdt');

function runDemo() {
  const cluster = new SyncCluster(['edge-us', 'edge-eu', 'mobile-1']);
  const us = cluster.node('edge-us');
  const eu = cluster.node('edge-eu');
  const mob = cluster.node('mobile-1');

  // Phase 1: Shared initial state
  us.addToSet('checklist', 'design-api');
  us.addToSet('checklist', 'write-tests');
  us.incrementCounter('likes', 3);
  us.setRegister('doc_title', 'Q1 Launch Plan', 1);
  us.setMapKey('settings', 'theme', 'dark', 1);
  us.setMapKey('settings', 'autosave', true, 1);
  cluster.gossipRound();

  // Phase 2: Isolate mobile-1 and partition edge-us <-> edge-eu
  cluster.isolate('mobile-1');
  cluster.partition('edge-us', 'edge-eu');

  // Concurrent offline edits during partition:
  // mobile-1 removes 'write-tests', edge-us concurrently re-adds 'write-tests' (add-wins!)
  mob.removeFromSet('checklist', 'write-tests');
  mob.addToSet('checklist', 'offline-sync');
  mob.decrementCounter('likes', 1);
  mob.setRegister('doc_title', 'Q1 Launch Plan (Mobile)', 5);
  mob.deleteMapKey('settings', 'autosave', 3);

  us.addToSet('checklist', 'write-tests');
  us.incrementCounter('likes', 4);
  us.setRegister('doc_title', 'Q1 Launch Plan (Final)', 8);

  eu.addToSet('checklist', 'deploy-eu');
  eu.incrementCounter('likes', 2);
  eu.setMapKey('settings', 'region', 'eu-central-1', 4);

  const preHealConverged = cluster.hasConverged();

  // Phase 3: Heal network and gossip to convergence
  cluster.healAll();
  const gossipOps = cluster.gossipRound();
  const postHealConverged = cluster.hasConverged();

  return {
    preHealConverged,
    postHealConverged,
    gossipOps,
    convergedState: us.snapshot(),
  };
}

function runVerifyLaws() {
  const gA = new GCounter('a');
  const gB = new GCounter('b');
  const gC = new GCounter('c');
  gA.increment(2);
  gB.increment(5);
  gC.increment(1);

  const pnA = new PNCounter('a');
  const pnB = new PNCounter('b');
  const pnC = new PNCounter('c');
  pnA.increment(4);
  pnB.decrement(2);
  pnC.increment(1);

  const rA = new LWWRegister('a');
  const rB = new LWWRegister('b');
  const rC = new LWWRegister('c');
  rA.set('alpha', 10);
  rB.set('beta', 10);
  rC.set('gamma', 8);

  const sA = new ORSet('a');
  const sB = new ORSet('b');
  const sC = new ORSet('c');
  sA.add('x');
  sB.merge(sA);
  sB.remove('x');
  sC.add('x');
  sC.add('y');

  const mA = new LWWMap('a');
  const mB = new LWWMap('b');
  const mC = new LWWMap('c');
  mA.set('k1', 100, 1);
  mB.delete('k1', 2);
  mC.set('k2', 'ok', 3);

  const results = {
    GCounter: verifySemilatticeLaws(gA, gB, gC),
    PNCounter: verifySemilatticeLaws(pnA, pnB, pnC),
    LWWRegister: verifySemilatticeLaws(rA, rB, rC),
    ORSet: verifySemilatticeLaws(sA, sB, sC),
    LWWMap: verifySemilatticeLaws(mA, mB, mC),
  };

  const allPassed = Object.values(results).every((r) => r.allPassed);
  return { allPassed, results };
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] || 'demo';
  const asJson = args.includes('--json');

  if (cmd === 'demo') {
    const out = runDemo();
    if (asJson) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log('=== CRDT Multi-Replica Partition & Delta Sync Demo ===');
      console.log(`Converged before heal : ${out.preHealConverged}`);
      console.log(`Gossip sync operations: ${out.gossipOps}`);
      console.log(`Converged after heal  : ${out.postHealConverged}`);
      console.log('Converged state:');
      console.log(JSON.stringify(out.convergedState, null, 2));
    }
    process.exit(out.postHealConverged ? 0 : 1);
  }

  if (cmd === 'verify') {
    const out = runVerifyLaws();
    if (asJson) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log('=== CRDT Semilattice Law Verification ===');
      for (const [name, res] of Object.entries(out.results)) {
        console.log(
          `${name.padEnd(12)} | commutative=${res.commutative} associative=${res.associative} idempotent=${res.idempotent}`
        );
      }
      console.log(`All laws passed: ${out.allPassed}`);
    }
    process.exit(out.allPassed ? 0 : 1);
  }

  console.error('Usage: node cli.js [demo|verify] [--json]');
  process.exit(2);
}

if (require.main === module) {
  main();
}

module.exports = { runDemo, runVerifyLaws };
