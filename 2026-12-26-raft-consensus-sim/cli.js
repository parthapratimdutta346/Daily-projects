'use strict';

const { RaftCluster } = require('./raft');

function parseArgs(argv) {
  const args = argv.slice(2);
  const command = args[0] && !args[0].startsWith('--') ? args[0] : 'demo';
  const flags = {};

  for (let i = command === args[0] ? 1 : 0; i < args.length; i += 1) {
    const token = args[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = args[i + 1];
    if (!next || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { command, flags };
}

function formatStateTable(snap) {
  const header = 'NODE | ALIVE | ROLE      | TERM | LOG | COMMIT | APPLIED | STATE_MACHINE';
  const divider = '-'.repeat(header.length);
  const rows = snap.nodes.map((n) => {
    const alive = n.alive ? 'yes  ' : 'no   ';
    const role = n.role.padEnd(9);
    const term = String(n.term).padStart(4);
    const logLen = String(n.logLength).padStart(3);
    const commit = String(n.commitIndex).padStart(6);
    const applied = String(n.lastApplied).padStart(7);
    const kv = JSON.stringify(n.stateMachine);
    return `${n.id.padEnd(4)} | ${alive} | ${role} | ${term} | ${logLen} | ${commit} | ${applied} | ${kv}`;
  });
  return [header, divider, ...rows].join('\n');
}

function runDemo(jsonOutput = false) {
  const cluster = new RaftCluster({ nodeCount: 5, seed: 20261226 });

  // Phase 1: Initial leader election
  const leader1 = cluster.waitForLeader(100);
  if (!leader1) {
    throw new Error('Failed to elect initial leader');
  }
  const initialTerm = leader1.currentTerm;
  cluster.submitCommand('SET region us-east');
  cluster.submitCommand('SET replicas 5');
  cluster.runTicks(15);

  // Phase 2: Network partition isolating leader1 + 1 follower (minority) vs 3 nodes (majority)
  const minority = [leader1.id];
  for (const id of cluster.nodeIds) {
    if (id !== leader1.id && minority.length < 2) {
      minority.push(id);
    }
  }
  const majority = cluster.nodeIds.filter((id) => !minority.includes(id));
  cluster.partition(minority, majority);

  // Stale command sent to minority leader must NOT commit
  cluster.submitCommand('SET stale_write should_not_commit', leader1.id);

  // Majority side elects a new leader and commits new entries
  const leader2 = cluster.waitForLeader(100, majority);
  if (!leader2) {
    throw new Error('Majority partition failed to elect new leader');
  }
  const failoverTerm = leader2.currentTerm;
  cluster.submitCommand('SET status failover_ok', leader2.id);
  cluster.submitCommand('SET version v2', leader2.id);
  cluster.runTicks(20);

  // Phase 3: Heal partition and verify reconciliation
  cluster.heal();
  cluster.runTicks(30);

  const invariants = cluster.verifyInvariants();
  const snap = cluster.snapshot();

  if (jsonOutput) {
    console.log(
      JSON.stringify(
        {
          scenario: '5-node Raft partition & recovery demo',
          initialLeader: { id: leader1.id, term: initialTerm },
          minority,
          majority,
          failoverLeader: { id: leader2.id, term: failoverTerm },
          invariants,
          snapshot: snap,
          eventCount: cluster.events.length,
        },
        null,
        2
      )
    );
  } else {
    console.log('=== Raft Consensus Simulator: 5-Node Partition & Recovery Demo ===\n');
    console.log(`Initial leader elected : ${leader1.id} (term ${initialTerm})`);
    console.log(`Partition created      : minority=[${minority.join(',')}] vs majority=[${majority.join(',')}]`);
    console.log(`Failover leader elected: ${leader2.id} (term ${failoverTerm})`);
    console.log(`Partition healed       : tick ${snap.tick}\n`);
    console.log(formatStateTable(snap));
    console.log(`\nInvariant check: ${invariants.ok ? 'PASS' : 'FAIL'}`);
    if (!invariants.ok) {
      console.error(invariants.violations.join('\n'));
      process.exitCode = 1;
    }
  }
}

function runSimulate(flags) {
  const nodeCount = Number(flags.nodes ?? 5);
  const ticks = Number(flags.ticks ?? 150);
  const seed = Number(flags.seed ?? 42);
  const dropRate = Number(flags['drop-rate'] ?? 0);
  const jsonOutput = Boolean(flags.json);

  const cluster = new RaftCluster({ nodeCount, seed, dropRate });
  const leader = cluster.waitForLeader(Math.min(80, ticks));
  if (leader) {
    cluster.submitCommand('SET alpha 1');
    cluster.submitCommand('SET beta 2');
  }

  const partitionAt = flags['partition-at'] !== undefined ? Number(flags['partition-at']) : null;
  const healAt = flags['heal-at'] !== undefined ? Number(flags['heal-at']) : null;

  while (cluster.tickCount < ticks) {
    if (partitionAt !== null && cluster.tickCount === partitionAt) {
      const split = Math.floor(nodeCount / 2);
      cluster.partition(cluster.nodeIds.slice(0, split), cluster.nodeIds.slice(split));
    }
    if (healAt !== null && cluster.tickCount === healAt) {
      cluster.heal();
    }
    if (cluster.tickCount % 25 === 0 && cluster.getLeader()) {
      cluster.submitCommand(`SET tick_${cluster.tickCount} ok`);
    }
    cluster.step();
  }

  const invariants = cluster.verifyInvariants();
  const snap = cluster.snapshot();

  if (jsonOutput) {
    console.log(JSON.stringify({ seed, nodeCount, ticks, invariants, snapshot: snap }, null, 2));
  } else {
    console.log(`=== Raft Simulation (nodes=${nodeCount}, ticks=${ticks}, seed=${seed}, dropRate=${dropRate}) ===\n`);
    console.log(formatStateTable(snap));
    console.log(`\nEvents recorded: ${cluster.events.length} | Invariants: ${invariants.ok ? 'PASS' : 'FAIL'}`);
  }
  if (!invariants.ok) process.exitCode = 1;
}

function runVerify() {
  const sizes = [3, 5, 7];
  const seeds = [1, 7, 42, 99, 2026];
  let checks = 0;

  for (const nodeCount of sizes) {
    for (const seed of seeds) {
      const cluster = new RaftCluster({ nodeCount, seed, dropRate: 0.05 });
      cluster.waitForLeader(100);
      cluster.submitCommand('SET k1 v1');
      cluster.runTicks(20);

      const split = Math.floor(nodeCount / 2);
      cluster.partition(cluster.nodeIds.slice(0, split), cluster.nodeIds.slice(split));
      cluster.waitForLeader(100, cluster.nodeIds.slice(split));
      cluster.submitCommand('SET k2 v2', cluster.getLeader(cluster.nodeIds.slice(split))?.id);
      cluster.runTicks(25);

      cluster.heal();
      cluster.runTicks(35);

      const inv = cluster.verifyInvariants();
      checks += 1;
      if (!inv.ok) {
        console.error(`FAIL (nodes=${nodeCount}, seed=${seed}): ${inv.violations.join('; ')}`);
        process.exit(1);
      }
    }
  }
  console.log(`Verified ${checks} randomized partition/loss simulations across cluster sizes [${sizes.join(', ')}]: ALL PASS`);
}

function main() {
  const { command, flags } = parseArgs(process.argv);
  if (command === 'demo') {
    runDemo(Boolean(flags.json));
  } else if (command === 'simulate') {
    runSimulate(flags);
  } else if (command === 'verify') {
    runVerify();
  } else {
    console.log('Usage: node cli.js [demo|simulate|verify] [--nodes 5] [--ticks 150] [--seed 42] [--drop-rate 0] [--partition-at 60] [--heal-at 110] [--json]');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}
