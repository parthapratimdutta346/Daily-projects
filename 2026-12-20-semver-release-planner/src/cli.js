'use strict';

const fs = require('node:fs');
const {
  compareSemver,
  satisfies,
  planRelease,
  generateChangelog,
} = require('./semver');

function usage() {
  console.log(`Usage:
  node src/cli.js compare <v1> <v2>
  node src/cli.js check <version> "<range>"
  node src/cli.js bump <current-version> --commits <file> [--json]
  node src/cli.js changelog <current-version> --commits <file>`);
}

function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  if (!cmd || cmd === '--help' || cmd === '-h') {
    usage();
    return 0;
  }

  if (cmd === 'compare') {
    const [, v1, v2] = argv;
    if (!v1 || !v2) {
      usage();
      return 1;
    }
    const cmp = compareSemver(v1, v2);
    const symbol = cmp < 0 ? '<' : cmp > 0 ? '>' : '==';
    console.log(`${v1} ${symbol} ${v2}`);
    return 0;
  }

  if (cmd === 'check') {
    const [, version, range] = argv;
    if (!version || !range) {
      usage();
      return 1;
    }
    const ok = satisfies(version, range);
    console.log(`${version} ${ok ? 'SATISFIES' : 'DOES NOT SATISFY'} ${range}`);
    return ok ? 0 : 1;
  }

  if (cmd === 'bump' || cmd === 'changelog') {
    const current = argv[1];
    const commitsFile = getFlagValue(argv, '--commits');
    const asJson = argv.includes('--json');
    if (!current || !commitsFile) {
      usage();
      return 1;
    }
    const commitsText = fs.readFileSync(commitsFile, 'utf8');
    const plan = planRelease(current, commitsText);

    if (cmd === 'changelog') {
      console.log(generateChangelog(plan));
      return 0;
    }

    if (asJson) {
      console.log(JSON.stringify(plan, null, 2));
      return 0;
    }

    console.log(`Current:  ${plan.currentVersion}`);
    console.log(`Bump:     ${plan.bump}`);
    console.log(`Next:     ${plan.nextVersion}`);
    console.log(`Commits:  ${plan.totalCommits} (${plan.breakingCount} breaking)`);
    return 0;
  }

  console.error(`Unknown command: ${cmd}`);
  usage();
  return 1;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main };
