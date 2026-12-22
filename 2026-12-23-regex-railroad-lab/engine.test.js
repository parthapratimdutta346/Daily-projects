'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseRegexAst,
  analyzeBacktrackingRisk,
  runMatch,
  renderRailroadSvg,
} = require('./engine');

test('parseRegexAst parses groups, alternations, classes, and quantifiers', () => {
  const ast = parseRegexAst('(foo|bar)+\\d{2,4}');
  assert.equal(ast.type, 'seq');
  assert.equal(ast.items.length, 2);
  assert.equal(ast.items[0].type, 'repeat');
  assert.equal(ast.items[0].node.type, 'group');
  assert.equal(ast.items[0].node.body.type, 'alt');
  assert.equal(ast.items[1].raw, '{2,4}');
});

test('renderRailroadSvg outputs valid SVG markup with labeled tokens', () => {
  const ast = parseRegexAst('v?(\\d+)\\.(\\d+)');
  const svg = renderRailroadSvg(ast);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /digit \[0-9\]/);
  assert.match(svg, /<\/svg>$/);
});

test('runMatch returns matches and capture groups accurately', () => {
  const res = runMatch('v?(\\d+)\\.(\\d+)\\.(\\d+)', 'g', 'a v1.2.3 b 4.5.6');
  assert.equal(res.ok, true);
  assert.equal(res.matches.length, 2);
  assert.equal(res.matches[0].match, 'v1.2.3');
  assert.deepEqual(res.matches[0].groups, ['1', '2', '3']);
  assert.equal(res.matches[1].match, '4.5.6');
});

test('analyzeBacktrackingRisk flags nested quantifiers as high risk', () => {
  const warnings = analyzeBacktrackingRisk('^(a+)+$');
  assert.ok(warnings.some((w) => w.level === 'high'));
});

test('runMatch catches invalid regex syntax cleanly', () => {
  const res = runMatch('[unclosed', 'g', 'abc');
  assert.equal(res.ok, false);
  assert.ok(res.error);
});
