(function () {
  'use strict';

  const { parseRegexAst, analyzeBacktrackingRisk, runMatch, renderRailroadSvg } = window.RegexLabEngine;

  const PRESETS = {
    semver: {
      pattern: 'v?(\\d+)\\.(\\d+)\\.(\\d+)(?:-([a-z0-9.-]+))?',
      flags: 'gi',
      sample: 'Releases: v1.2.3, 2.0.0-beta.1, and 0.14.9-rc.2 shipped cleanly.',
    },
    email: {
      pattern: '([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})',
      flags: 'g',
      sample: 'Contacts: dev@example.com, ops.team@company.org, invalid@bad',
    },
    date: {
      pattern: '(\\d{4})-(\\d{2})-(\\d{2})',
      flags: 'g',
      sample: 'Milestones: 2026-12-20, 2026-12-22, and 2026-12-23.',
    },
    hex: {
      pattern: '#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\\b',
      flags: 'g',
      sample: 'Palette: #0f172a, #38bdf8, #fff, and invalid #12345.',
    },
    redos: {
      pattern: '^(a+)+$',
      flags: 'm',
      sample: 'aaaa\naaaa\nbbbb',
    },
  };

  const patternInput = document.getElementById('patternInput');
  const sampleInput = document.getElementById('sampleInput');
  const flagBoxes = Array.from(document.querySelectorAll('.flags input[type="checkbox"]'));
  const statusBadge = document.getElementById('statusBadge');
  const diagramEl = document.getElementById('diagram');
  const warningsEl = document.getElementById('warnings');
  const riskSummary = document.getElementById('riskSummary');
  const matchCount = document.getElementById('matchCount');
  const highlightOutput = document.getElementById('highlightOutput');
  const groupsTable = document.getElementById('groupsTable');

  function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function applyPreset(name) {
    const p = PRESETS[name];
    if (!p) return;
    patternInput.value = p.pattern;
    sampleInput.value = p.sample;
    flagBoxes.forEach((box) => {
      box.checked = p.flags.includes(box.value);
    });
    update();
  }

  function renderHighlights(text, matches) {
    if (!matches.length) return escHtml(text);
    let out = '';
    let cursor = 0;
    for (const m of matches) {
      if (m.index < cursor) continue;
      out += escHtml(text.slice(cursor, m.index));
      out += `<mark>${escHtml(text.slice(m.index, m.end) || '∅')}</mark>`;
      cursor = m.end;
    }
    out += escHtml(text.slice(cursor));
    return out;
  }

  function update() {
    const pattern = patternInput.value;
    const text = sampleInput.value;
    const flags = flagBoxes.filter((b) => b.checked).map((b) => b.value).join('');

    const matchResult = runMatch(pattern, flags, text);
    if (!matchResult.ok) {
      statusBadge.textContent = 'Invalid Regex';
      statusBadge.className = 'badge err';
      diagramEl.innerHTML = `<p class="muted">${escHtml(matchResult.error)}</p>`;
      highlightOutput.textContent = text;
      matchCount.textContent = '0 matches';
      groupsTable.innerHTML = '<p class="muted">Fix the regex syntax to inspect capture groups.</p>';
      warningsEl.innerHTML = '';
      riskSummary.textContent = '';
      return;
    }

    statusBadge.textContent = 'Valid';
    statusBadge.className = 'badge ok';

    try {
      const ast = parseRegexAst(pattern);
      diagramEl.innerHTML = renderRailroadSvg(ast);
    } catch (err) {
      diagramEl.innerHTML = `<p class="muted">Diagram note: ${escHtml(err.message)}</p>`;
    }

    const warnings = analyzeBacktrackingRisk(pattern);
    warningsEl.innerHTML = warnings
      .map((w) => `<li class="${w.level}">${escHtml(w.message)}</li>`)
      .join('');
    riskSummary.textContent = warnings.some((w) => w.level === 'high')
      ? 'High backtracking risk'
      : 'No severe ReDoS pattern detected';

    highlightOutput.innerHTML = renderHighlights(text, matchResult.matches);
    matchCount.textContent = `${matchResult.matches.length} match${matchResult.matches.length === 1 ? '' : 'es'}`;

    if (!matchResult.matches.length) {
      groupsTable.innerHTML = '<p class="muted">No matches yet.</p>';
    } else {
      const rows = matchResult.matches
        .map((m, i) => {
          const gText = m.groups.length
            ? m.groups.map((g, gi) => `$${gi + 1}: ${g === undefined ? '∅' : g}`).join(' | ')
            : '(none)';
          return `<tr><td>#${i + 1}</td><td>${m.index}–${m.end}</td><td>${escHtml(m.match)}</td><td>${escHtml(gText)}</td></tr>`;
        })
        .join('');
      groupsTable.innerHTML = `<table><thead><tr><th>#</th><th>Span</th><th>Match</th><th>Groups</th></tr></thead><tbody>${rows}</tbody></table>`;
    }
  }

  document.getElementById('presets').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-preset]');
    if (btn) applyPreset(btn.dataset.preset);
  });

  patternInput.addEventListener('input', update);
  sampleInput.addEventListener('input', update);
  flagBoxes.forEach((b) => b.addEventListener('change', update));

  applyPreset('semver');
})();
