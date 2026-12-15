#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { describeCron, findCollisions, getNextRuns, parseCron } from './cron.js';

function printHelp() {
  console.log(`Cron Schedule Inspector (Node.js)

Usage:
  node src/cli.js inspect "<cron-expr>" [--count 5] [--tz UTC] [--from ISO_DATE] [--json]
  node src/cli.js check-collisions --file <jobs.json> [--hours 24] [--tz UTC] [--from ISO_DATE] [--json]
  node src/cli.js --help

Examples:
  node src/cli.js inspect "*/15 9-17 * * 1-5" --count 5 --tz Asia/Kolkata
  node src/cli.js inspect "@daily" --tz America/New_York --json
  node src/cli.js check-collisions --file sample-jobs.json --hours 24 --tz Asia/Kolkata
`);
}

function parseFlags(args) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--help' || token === '-h') {
      flags.help = true;
    } else if (token === '--json') {
      flags.json = true;
    } else if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`Missing value for flag --${key}`);
      }
      flags[key] = next;
      i += 1;
    } else {
      positionals.push(token);
    }
  }

  return { positionals, flags };
}

function runInspect(positionals, flags) {
  const expr = positionals[0];
  if (!expr) {
    throw new Error('Missing cron expression. Run with --help for usage.');
  }

  const count = flags.count !== undefined ? Number(flags.count) : 5;
  const timeZone = flags.tz ?? 'UTC';
  const from = flags.from ? new Date(flags.from) : new Date();

  const parsed = parseCron(expr);
  const summary = describeCron(expr);
  const nextRuns = getNextRuns(expr, { count, from, timeZone });

  const payload = {
    expression: parsed.original,
    expanded: parsed.expanded,
    description: summary,
    timeZone,
    nextRuns,
  };

  if (flags.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(`Expression : ${payload.expression}`);
  if (payload.expanded !== payload.expression) {
    console.log(`Expanded   : ${payload.expanded}`);
  }
  console.log(`Summary    : ${payload.description}`);
  console.log(`Time Zone  : ${payload.timeZone}`);
  console.log(`Next ${nextRuns.length} Run(s):`);
  nextRuns.forEach((run, idx) => {
    console.log(`  ${idx + 1}. ${run.local}  [${run.isoUtc}]`);
  });
}

function runCheckCollisions(flags) {
  if (!flags.file) {
    throw new Error('Missing --file <jobs.json> for check-collisions');
  }

  const resolvedPath = path.resolve(process.cwd(), flags.file);
  const raw = fs.readFileSync(resolvedPath, 'utf8');
  const jobs = JSON.parse(raw);

  const windowHours = flags.hours !== undefined ? Number(flags.hours) : 24;
  const timeZone = flags.tz ?? 'UTC';
  const from = flags.from ? new Date(flags.from) : new Date();

  const collisions = findCollisions(jobs, { windowHours, from, timeZone });

  const payload = {
    file: flags.file,
    windowHours,
    timeZone,
    collisionCount: collisions.length,
    collisions,
  };

  if (flags.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(`Checked ${jobs.length} jobs over ${windowHours}h (${timeZone})`);
  if (collisions.length === 0) {
    console.log('No simultaneous schedule collisions found.');
    return;
  }

  console.log(`Found ${collisions.length} collision window(s):`);
  collisions.forEach((item, idx) => {
    console.log(`  ${idx + 1}. ${item.local} -> ${item.jobs.join(', ')}`);
  });
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  const { positionals, flags } = parseFlags(args);
  if (flags.help) {
    printHelp();
    return;
  }

  const command = positionals[0];
  if (command === 'inspect') {
    runInspect(positionals.slice(1), flags);
  } else if (command === 'check-collisions') {
    runCheckCollisions(flags);
  } else {
    throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }
}

try {
  main();
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
}
