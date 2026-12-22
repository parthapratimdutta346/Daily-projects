/* Zero-dependency Regex parser, SVG railroad layout, match debugger, and risk analyzer. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RegexLabEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ESCAPE_LABELS = {
    d: 'digit [0-9]',
    D: 'non-digit',
    w: 'word [a-zA-Z0-9_]',
    W: 'non-word',
    s: 'whitespace',
    S: 'non-whitespace',
    b: 'word boundary',
    B: 'non-boundary',
    n: 'newline',
    r: 'carriage return',
    t: 'tab',
  };

  function parseRegexAst(pattern) {
    let pos = 0;

    function parseSequence() {
      const items = [];
      while (pos < pattern.length) {
        const ch = pattern[pos];
        if (ch === ')' || ch === '|') break;
        const atom = parseAtom();
        if (atom) {
          const quant = parseQuantifier();
          if (quant) {
            items.push({ type: 'repeat', node: atom, ...quant });
          } else {
            items.push(atom);
          }
        }
      }
      return { type: 'seq', items };
    }

    function parseAlternation() {
      const branches = [parseSequence()];
      while (pos < pattern.length && pattern[pos] === '|') {
        pos += 1;
        branches.push(parseSequence());
      }
      return branches.length === 1 ? branches[0] : { type: 'alt', branches };
    }

    function parseAtom() {
      const ch = pattern[pos];
      if (ch === '(') {
        pos += 1;
        let nonCapturing = false;
        let label = 'group';
        if (pattern[pos] === '?' && pattern[pos + 1] === ':') {
          nonCapturing = true;
          label = 'non-capturing';
          pos += 2;
        }
        const body = parseAlternation();
        if (pattern[pos] === ')') pos += 1;
        else throw new SyntaxError(`Unclosed "(" in pattern`);
        return { type: 'group', body, nonCapturing, label };
      }

      if (ch === '[') {
        const start = pos;
        pos += 1;
        if (pattern[pos] === '^') pos += 1;
        if (pattern[pos] === ']') pos += 1;
        while (pos < pattern.length && pattern[pos] !== ']') {
          if (pattern[pos] === '\\') pos += 2;
          else pos += 1;
        }
        if (pattern[pos] !== ']') throw new SyntaxError(`Unclosed "[" in pattern`);
        pos += 1;
        return { type: 'class', text: pattern.slice(start, pos) };
      }

      if (ch === '\\') {
        pos += 1;
        if (pos >= pattern.length) throw new SyntaxError('Trailing backslash');
        const esc = pattern[pos];
        pos += 1;
        return {
          type: ESCAPE_LABELS[esc] ? 'escape' : 'literal',
          text: ESCAPE_LABELS[esc] || esc,
          raw: '\\' + esc,
        };
      }

      if (ch === '^') {
        pos += 1;
        return { type: 'anchor', text: 'start ^' };
      }
      if (ch === '$') {
        pos += 1;
        return { type: 'anchor', text: 'end $' };
      }
      if (ch === '.') {
        pos += 1;
        return { type: 'wildcard', text: 'any char .' };
      }

      pos += 1;
      return { type: 'literal', text: ch };
    }

    function parseQuantifier() {
      const ch = pattern[pos];
      if (!ch) return null;
      let q = null;
      if (ch === '*') {
        q = { min: 0, max: Infinity, raw: '*' };
        pos += 1;
      } else if (ch === '+') {
        q = { min: 1, max: Infinity, raw: '+' };
        pos += 1;
      } else if (ch === '?') {
        q = { min: 0, max: 1, raw: '?' };
        pos += 1;
      } else if (ch === '{') {
        const rest = pattern.slice(pos);
        const m = rest.match(/^\{(\d+)(?:,(\d*))?\}/);
        if (m) {
          const min = Number(m[1]);
          const max = m[2] === undefined ? min : m[2] === '' ? Infinity : Number(m[2]);
          q = { min, max, raw: m[0] };
          pos += m[0].length;
        }
      }
      if (q && pattern[pos] === '?') {
        q.lazy = true;
        q.raw += '?';
        pos += 1;
      } else if (q) {
        q.lazy = false;
      }
      return q;
    }

    // Merge consecutive literals for cleaner railroad boxes
    function compact(node) {
      if (node.type === 'seq') {
        const out = [];
        for (const item of node.items.map(compact)) {
          const prev = out[out.length - 1];
          if (prev && prev.type === 'literal' && item.type === 'literal' && !prev.raw && !item.raw) {
            prev.text += item.text;
          } else {
            out.push(item);
          }
        }
        return { type: 'seq', items: out };
      }
      if (node.type === 'alt') return { ...node, branches: node.branches.map(compact) };
      if (node.type === 'group') return { ...node, body: compact(node.body) };
      if (node.type === 'repeat') return { ...node, node: compact(node.node) };
      return node;
    }

    const ast = compact(parseAlternation());
    if (pos < pattern.length) {
      throw new SyntaxError(`Unexpected ")" at position ${pos}`);
    }
    return ast;
  }

  function analyzeBacktrackingRisk(pattern) {
    const warnings = [];
    // Detect classic nested unbounded quantifiers e.g. (a+)+, (\w*)+, (.+)*
    if (/\([^()]*[+*][^()]*\)[+*{]/.test(pattern)) {
      warnings.push({
        level: 'high',
        message: 'Nested quantifier detected (possible catastrophic backtracking / ReDoS risk).',
      });
    }
    if (/\.\*.*\.\*/.test(pattern)) {
      warnings.push({
        level: 'medium',
        message: 'Multiple greedy ".*" segments may cause excessive backtracking on non-matching input.',
      });
    }
    if (/^\^|\$$/.test(pattern) === false && pattern.length > 0) {
      warnings.push({
        level: 'info',
        message: 'Unanchored pattern — matches anywhere inside each line/text.',
      });
    }
    return warnings;
  }

  function runMatch(pattern, flags, text) {
    const cleanFlags = Array.from(new Set(String(flags || '').split('')))
      .filter((f) => 'gims'.includes(f))
      .join('');
    try {
      const re = new RegExp(pattern, cleanFlags);
      const matches = [];
      if (cleanFlags.includes('g')) {
        let m;
        let guard = 0;
        while ((m = re.exec(text)) !== null && guard < 500) {
          guard += 1;
          matches.push({
            index: m.index,
            end: m.index + m[0].length,
            match: m[0],
            groups: m.slice(1),
          });
          if (m[0].length === 0) re.lastIndex += 1;
        }
      } else {
        const m = re.exec(text);
        if (m) {
          matches.push({
            index: m.index,
            end: m.index + m[0].length,
            match: m[0],
            groups: m.slice(1),
          });
        }
      }
      return { ok: true, flags: cleanFlags, matches, error: null };
    } catch (err) {
      return { ok: false, flags: cleanFlags, matches: [], error: err.message };
    }
  }

  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Simple recursive layout producing an SVG string
  function renderRailroadSvg(ast) {
    const PAD_X = 14;
    const BOX_H = 30;
    const GAP_X = 22;
    const GAP_Y = 14;
    const CHAR_W = 7.4;

    function measure(node) {
      if (node.type === 'seq') {
        if (node.items.length === 0) return { w: 28, h: BOX_H, baseline: BOX_H / 2 };
        let w = 0;
        let above = BOX_H / 2;
        let below = BOX_H / 2;
        const parts = node.items.map(measure);
        parts.forEach((p, idx) => {
          w += p.w + (idx > 0 ? GAP_X : 0);
          above = Math.max(above, p.baseline);
          below = Math.max(below, p.h - p.baseline);
        });
        return { w, h: above + below, baseline: above, parts };
      }

      if (node.type === 'alt') {
        const parts = node.branches.map(measure);
        const maxW = Math.max(...parts.map((p) => p.w), 30);
        const totalH = parts.reduce((acc, p) => acc + p.h, 0) + GAP_Y * (parts.length - 1);
        return { w: maxW + 44, h: totalH, baseline: totalH / 2, parts, maxW };
      }

      if (node.type === 'group') {
        const inner = measure(node.body);
        return {
          w: inner.w + 24,
          h: inner.h + 26,
          baseline: inner.baseline + 16,
          inner,
        };
      }

      if (node.type === 'repeat') {
        const inner = measure(node.node);
        return {
          w: inner.w + 34,
          h: inner.h + 26,
          baseline: inner.baseline + 6,
          inner,
        };
      }

      const text = node.text || '';
      const w = Math.max(46, Math.round(text.length * CHAR_W + PAD_X * 2));
      return { w, h: BOX_H, baseline: BOX_H / 2 };
    }

    function draw(node, x, y, m) {
      const cy = y + m.baseline;
      if (node.type === 'seq') {
        if (node.items.length === 0) {
          return `<line x1="${x}" y1="${cy}" x2="${x + m.w}" y2="${cy}" class="rr-track"/>`;
        }
        let cx = x;
        let out = '';
        node.items.forEach((child, idx) => {
          const cm = m.parts[idx];
          if (idx > 0) {
            out += `<line x1="${cx - GAP_X}" y1="${cy}" x2="${cx}" y2="${cy}" class="rr-track"/>`;
          }
          out += draw(child, cx, cy - cm.baseline, cm);
          cx += cm.w + GAP_X;
        });
        return out;
      }

      if (node.type === 'alt') {
        let out = '';
        let curY = y;
        node.branches.forEach((br, idx) => {
          const bm = m.parts[idx];
          const bcy = curY + bm.baseline;
          const bx = x + 22 + (m.maxW - bm.w) / 2;
          out += `<path d="M${x},${cy} C${x + 12},${cy} ${x + 10},${bcy} ${x + 22},${bcy} L${bx},${bcy}" class="rr-track"/>`;
          out += draw(br, bx, curY, bm);
          out += `<path d="M${bx + bm.w},${bcy} L${x + m.w - 22},${bcy} C${x + m.w - 10},${bcy} ${x + m.w - 12},${cy} ${x + m.w},${cy}" class="rr-track"/>`;
          curY += bm.h + GAP_Y;
        });
        return out;
      }

      if (node.type === 'group') {
        const label = node.nonCapturing ? 'group (?: )' : 'capture ( )';
        return (
          `<rect x="${x + 2}" y="${y + 2}" width="${m.w - 4}" height="${m.h - 4}" rx="10" class="rr-group"/>` +
          `<text x="${x + 10}" y="${y + 13}" class="rr-group-label">${escHtml(label)}</text>` +
          `<line x1="${x}" y1="${cy}" x2="${x + 12}" y2="${cy}" class="rr-track"/>` +
          draw(node.body, x + 12, y + 16, m.inner) +
          `<line x1="${x + 12 + m.inner.w}" y1="${cy}" x2="${x + m.w}" y2="${cy}" class="rr-track"/>`
        );
      }

      if (node.type === 'repeat') {
        const label = node.raw;
        const innerX = x + 17;
        const innerY = y + 6;
        const botY = y + m.h - 6;
        let out = '';
        out += `<line x1="${x}" y1="${cy}" x2="${innerX}" y2="${cy}" class="rr-track"/>`;
        out += draw(node.node, innerX, innerY, m.inner);
        out += `<line x1="${innerX + m.inner.w}" y1="${cy}" x2="${x + m.w}" y2="${cy}" class="rr-track"/>`;
        if (node.max > 1) {
          out += `<path d="M${innerX + m.inner.w},${cy} C${innerX + m.inner.w + 12},${cy} ${innerX + m.inner.w + 12},${botY} ${innerX + m.inner.w},${botY} L${innerX},${botY} C${innerX - 12},${botY} ${innerX - 12},${cy} ${innerX},${cy}" class="rr-loop"/>`;
        }
        out += `<text x="${x + m.w / 2}" y="${botY + 3}" text-anchor="middle" class="rr-quant">${escHtml(label)}</text>`;
        return out;
      }

      const kindClass = `rr-box rr-${node.type}`;
      return (
        `<rect x="${x}" y="${y}" width="${m.w}" height="${BOX_H}" rx="7" class="${kindClass}"/>` +
        `<text x="${x + m.w / 2}" y="${y + BOX_H / 2 + 4}" text-anchor="middle" class="rr-text">${escHtml(node.text)}</text>`
      );
    }

    const layout = measure(ast);
    const totalW = layout.w + 60;
    const totalH = layout.h + 36;
    const startX = 30;
    const startY = 18;
    const cy = startY + layout.baseline;

    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" role="img" aria-label="Regex railroad diagram">` +
      `<circle cx="14" cy="${cy}" r="5" class="rr-endpoint"/>` +
      `<line x1="19" y1="${cy}" x2="${startX}" y2="${cy}" class="rr-track"/>` +
      draw(ast, startX, startY, layout) +
      `<line x1="${startX + layout.w}" y1="${cy}" x2="${totalW - 19}" y2="${cy}" class="rr-track"/>` +
      `<circle cx="${totalW - 14}" cy="${cy}" r="5" class="rr-endpoint"/>` +
      `</svg>`
    );
  }

  return {
    parseRegexAst,
    analyzeBacktrackingRisk,
    runMatch,
    renderRailroadSvg,
  };
});
