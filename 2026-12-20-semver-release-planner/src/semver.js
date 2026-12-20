'use strict';

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const COMMIT_HEADER_RE = /^([a-zA-Z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/;

const TYPE_GROUPS = {
  feat: 'Features',
  fix: 'Fixes',
  perf: 'Performance',
  refactor: 'Refactors',
  docs: 'Documentation',
  test: 'Tests',
  build: 'Build',
  ci: 'CI',
  chore: 'Chores',
};

function parseSemver(input) {
  if (typeof input !== 'string') {
    throw new Error(`Invalid semver input: expected string, got ${typeof input}`);
  }
  const trimmed = input.trim().replace(/^v(?=\d)/, '');
  const match = trimmed.match(SEMVER_RE);
  if (!match) {
    throw new Error(`Invalid SemVer 2.0.0 version: "${input}"`);
  }
  return {
    raw: input.trim(),
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
    build: match[5] ? match[5].split('.') : [],
  };
}

function formatSemver(v) {
  let out = `${v.major}.${v.minor}.${v.patch}`;
  if (v.prerelease && v.prerelease.length > 0) {
    out += `-${v.prerelease.join('.')}`;
  }
  if (v.build && v.build.length > 0) {
    out += `+${v.build.join('.')}`;
  }
  return out;
}

function compareIdentifiers(a, b) {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const diff = Number(a) - Number(b);
    return diff === 0 ? 0 : diff < 0 ? -1 : 1;
  }
  if (aNum && !bNum) return -1;
  if (!aNum && bNum) return 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareSemver(aInput, bInput) {
  const a = typeof aInput === 'string' ? parseSemver(aInput) : aInput;
  const b = typeof bInput === 'string' ? parseSemver(bInput) : bInput;

  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  const aPre = a.prerelease || [];
  const bPre = b.prerelease || [];
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const cmp = compareIdentifiers(aPre[i], bPre[i]);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

function bumpVersion(versionInput, bumpType) {
  const v = typeof versionInput === 'string' ? parseSemver(versionInput) : versionInput;
  if (bumpType === 'none') {
    return formatSemver({ major: v.major, minor: v.minor, patch: v.patch, prerelease: v.prerelease, build: [] });
  }
  if (bumpType === 'major') {
    return `${v.major + 1}.0.0`;
  }
  if (bumpType === 'minor') {
    return `${v.major}.${v.minor + 1}.0`;
  }
  if (bumpType === 'patch') {
    if (v.prerelease.length > 0) {
      return `${v.major}.${v.minor}.${v.patch}`;
    }
    return `${v.major}.${v.minor}.${v.patch + 1}`;
  }
  throw new Error(`Unknown bump type: "${bumpType}"`);
}

function expandComparator(token) {
  const t = token.trim();
  if (!t || t === '*' || t.toLowerCase() === 'x') {
    return () => true;
  }

  // Caret range: ^1.2.3, ^0.2.3, ^0.0.3
  if (t.startsWith('^')) {
    const base = parseSemver(t.slice(1));
    let upper;
    if (base.major > 0) {
      upper = { major: base.major + 1, minor: 0, patch: 0, prerelease: [] };
    } else if (base.minor > 0) {
      upper = { major: 0, minor: base.minor + 1, patch: 0, prerelease: [] };
    } else {
      upper = { major: 0, minor: 0, patch: base.patch + 1, prerelease: [] };
    }
    return (v) => compareSemver(v, base) >= 0 && compareSemver(v, upper) < 0;
  }

  // Tilde range: ~1.2.3
  if (t.startsWith('~')) {
    const base = parseSemver(t.slice(1));
    const upper = { major: base.major, minor: base.minor + 1, patch: 0, prerelease: [] };
    return (v) => compareSemver(v, base) >= 0 && compareSemver(v, upper) < 0;
  }

  // Wildcard: 1.x, 1.2.x, 1.*, 1.2.*
  const wildMatch = t.match(/^(\d+)\.(x|X|\*)(?:\.(x|X|\*))?$/);
  if (wildMatch) {
    const major = Number(wildMatch[1]);
    return (v) => v.major === major;
  }
  const wildMinorMatch = t.match(/^(\d+)\.(\d+)\.(x|X|\*)$/);
  if (wildMinorMatch) {
    const major = Number(wildMinorMatch[1]);
    const minor = Number(wildMinorMatch[2]);
    return (v) => v.major === major && v.minor === minor;
  }

  // Comparison operators
  const opMatch = t.match(/^(>=|<=|>|<|=)(.+)$/);
  if (opMatch) {
    const op = opMatch[1];
    const target = parseSemver(opMatch[2]);
    if (op === '>=') return (v) => compareSemver(v, target) >= 0;
    if (op === '<=') return (v) => compareSemver(v, target) <= 0;
    if (op === '>') return (v) => compareSemver(v, target) > 0;
    if (op === '<') return (v) => compareSemver(v, target) < 0;
    return (v) => compareSemver(v, target) === 0;
  }

  // Exact version
  const exact = parseSemver(t);
  return (v) => compareSemver(v, exact) === 0;
}

function satisfies(versionInput, rangeInput) {
  const version = typeof versionInput === 'string' ? parseSemver(versionInput) : versionInput;
  if (typeof rangeInput !== 'string' || !rangeInput.trim()) {
    throw new Error('Range expression must be a non-empty string');
  }
  // Support OR groups separated by ||
  const orGroups = rangeInput.split('||').map((s) => s.trim()).filter(Boolean);
  return orGroups.some((group) => {
    const tokens = group.split(/\s+/).filter(Boolean);
    return tokens.every((tok) => expandComparator(tok)(version));
  });
}

function parseConventionalCommits(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const commits = [];
  let current = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^BREAKING[ -]CHANGE:\s*/i.test(line)) {
      const note = line.replace(/^BREAKING[ -]CHANGE:\s*/i, '').trim();
      if (current) {
        current.breaking = true;
        current.breakingNotes.push(note);
      }
      continue;
    }

    const match = line.match(COMMIT_HEADER_RE);
    if (match) {
      current = {
        raw: line,
        type: match[1].toLowerCase(),
        scope: match[2] || null,
        breaking: Boolean(match[3]),
        description: match[4].trim(),
        breakingNotes: [],
      };
      commits.push(current);
    } else if (current) {
      current.raw += ` ${line}`;
    } else {
      commits.push({
        raw: line,
        type: 'other',
        scope: null,
        breaking: false,
        description: line,
        breakingNotes: [],
      });
    }
  }
  return commits;
}

function planRelease(currentVersionInput, commitsText) {
  const current = parseSemver(currentVersionInput);
  const commits = parseConventionalCommits(commitsText);

  let hasBreaking = false;
  let hasFeat = false;
  let hasPatch = false;

  for (const c of commits) {
    if (c.breaking) hasBreaking = true;
    else if (c.type === 'feat') hasFeat = true;
    else if (c.type === 'fix' || c.type === 'perf') hasPatch = true;
  }

  let bump = 'none';
  if (hasBreaking) {
    bump = current.major === 0 ? 'minor' : 'major';
  } else if (hasFeat) {
    bump = current.major === 0 ? 'minor' : 'minor';
  } else if (hasPatch) {
    bump = 'patch';
  }

  const nextVersion = bumpVersion(current, bump);
  return {
    currentVersion: formatSemver(current),
    nextVersion,
    bump,
    totalCommits: commits.length,
    breakingCount: commits.filter((c) => c.breaking).length,
    commits,
  };
}

function generateChangelog(plan) {
  const out = [];
  out.push(`## ${plan.nextVersion} (from ${plan.currentVersion} — ${plan.bump})`);
  out.push('');

  const breaking = plan.commits.filter((c) => c.breaking);
  if (breaking.length > 0) {
    out.push('### Breaking Changes');
    for (const c of breaking) {
      const prefix = c.scope ? `**${c.scope}:** ` : '';
      const note = c.breakingNotes.length > 0 ? ` — ${c.breakingNotes.join('; ')}` : '';
      out.push(`- ${prefix}${c.description}${note}`);
    }
    out.push('');
  }

  const buckets = new Map();
  for (const c of plan.commits) {
    const label = TYPE_GROUPS[c.type] || 'Other';
    if (!buckets.has(label)) buckets.set(label, []);
    buckets.get(label).push(c);
  }

  const order = ['Features', 'Fixes', 'Performance', 'Refactors', 'Documentation', 'Tests', 'Build', 'CI', 'Chores', 'Other'];
  for (const section of order) {
    const items = buckets.get(section);
    if (!items || items.length === 0) continue;
    out.push(`### ${section}`);
    for (const c of items) {
      const prefix = c.scope ? `**${c.scope}:** ` : '';
      out.push(`- ${prefix}${c.description}`);
    }
    out.push('');
  }

  return out.join('\n').trimEnd();
}

module.exports = {
  parseSemver,
  formatSemver,
  compareSemver,
  bumpVersion,
  satisfies,
  parseConventionalCommits,
  planRelease,
  generateChangelog,
};
