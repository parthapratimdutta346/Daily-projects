'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseSemver,
  compareSemver,
  bumpVersion,
  satisfies,
  parseConventionalCommits,
  planRelease,
  generateChangelog,
} = require('../src/semver');

test('parseSemver parses valid SemVer 2.0.0 strings and rejects invalid ones', () => {
  const parsed = parseSemver('v2.4.1-beta.1+build.42');
  assert.equal(parsed.major, 2);
  assert.equal(parsed.minor, 4);
  assert.equal(parsed.patch, 1);
  assert.deepEqual(parsed.prerelease, ['beta', '1']);
  assert.deepEqual(parsed.build, ['build', '42']);

  assert.throws(() => parseSemver('01.2.3'));
  assert.throws(() => parseSemver('1.2'));
  assert.throws(() => parseSemver('not-a-version'));
});

test('compareSemver respects precedence including prerelease and build metadata', () => {
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.11'), -1);
  assert.equal(compareSemver('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0+build.1', '1.0.0+build.2'), 0);
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
});

test('satisfies evaluates caret, tilde, wildcard, comparator, and OR ranges', () => {
  assert.equal(satisfies('1.5.2', '^1.2.3'), true);
  assert.equal(satisfies('2.0.0', '^1.2.3'), false);
  assert.equal(satisfies('0.2.9', '^0.2.3'), true);
  assert.equal(satisfies('0.3.0', '^0.2.3'), false);
  assert.equal(satisfies('1.2.9', '~1.2.3'), true);
  assert.equal(satisfies('1.3.0', '~1.2.3'), false);
  assert.equal(satisfies('1.8.4', '1.x'), true);
  assert.equal(satisfies('2.0.0', '1.x || >=2.0.0 <3.0.0'), true);
  assert.equal(satisfies('3.0.0', '1.x || >=2.0.0 <3.0.0'), false);
});

test('planRelease computes major, minor, patch, none, and 0.x breaking bumps', () => {
  assert.equal(bumpVersion('1.2.3', 'patch'), '1.2.4');
  assert.equal(planRelease('1.2.3', 'fix(core): null check').nextVersion, '1.2.4');
  assert.equal(planRelease('1.2.3', 'feat: add export').nextVersion, '1.3.0');
  assert.equal(planRelease('1.2.3', 'feat!: drop node 16').nextVersion, '2.0.0');
  assert.equal(planRelease('0.4.2', 'feat!: change return shape').bump, 'minor');
  assert.equal(planRelease('0.4.2', 'feat!: change return shape').nextVersion, '0.5.0');
  assert.equal(planRelease('1.2.3', 'docs: fix typo\nchore: update lockfile').bump, 'none');
});

test('parseConventionalCommits and generateChangelog group sections and breaking notes', () => {
  const sample = [
    'feat(api): add pagination',
    'fix(ui): align button',
    'feat(cli)!: rename flag',
    'BREAKING CHANGE: Use --commits instead of --input.',
  ].join('\n');

  const commits = parseConventionalCommits(sample);
  assert.equal(commits.length, 3);
  assert.equal(commits[2].breaking, true);

  const md = generateChangelog(planRelease('1.0.0', sample));
  assert.match(md, /## 2\.0\.0 \(from 1\.0\.0 — major\)/);
  assert.match(md, /### Breaking Changes/);
  assert.match(md, /### Features/);
  assert.match(md, /### Fixes/);
});
