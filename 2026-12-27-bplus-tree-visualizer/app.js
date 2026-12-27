(function () {
  'use strict';

  const { BPlusTree } = window.BPlusTreeEngine;
  let tree = new BPlusTree(4);
  let activePath = new Set();

  const orderSelect = document.getElementById('order-select');
  const keyInput = document.getElementById('key-input');
  const valInput = document.getElementById('val-input');
  const rangeStart = document.getElementById('range-start');
  const rangeEnd = document.getElementById('range-end');
  const rangeOutput = document.getElementById('range-output');
  const traceLog = document.getElementById('trace-log');
  const svg = document.getElementById('tree-svg');
  const invBadge = document.getElementById('invariant-badge');

  function appendTrace(lines) {
    for (const line of lines) {
      const li = document.createElement('li');
      li.textContent = line;
      traceLog.prepend(li);
    }
    while (traceLog.children.length > 40) {
      traceLog.removeChild(traceLog.lastChild);
    }
  }

  function updateMetrics() {
    const stats = tree.getStats();
    document.getElementById('m-size').textContent = stats.size;
    document.getElementById('m-height').textContent = stats.height;
    document.getElementById('m-nodes').textContent = stats.nodeCount;
    document.getElementById('m-leaves').textContent = stats.leafCount;
    document.getElementById('m-fill').textContent = `${stats.fillFactor}%`;

    const inv = tree.validateInvariants();
    if (inv.ok) {
      invBadge.textContent = 'Invariants: PASS';
      invBadge.className = 'badge badge-ok';
    } else {
      invBadge.textContent = `Invariants: FAIL (${inv.violations[0]})`;
      invBadge.className = 'badge badge-err';
    }
  }

  function renderTree() {
    const levels = tree.getLevels();
    const rowHeight = 96;
    const cellW = 34;
    const nodeH = 38;
    const padX = 30;

    const leafLevel = levels[levels.length - 1];
    const leafPositions = new Map();
    let cursorX = padX;

    for (const leaf of leafLevel) {
      const w = Math.max(54, leaf.keys.length * cellW + 14);
      leafPositions.set(leaf.id, { x: cursorX + w / 2, w });
      cursorX += w + 24;
    }

    const totalWidth = Math.max(900, cursorX + padX);
    const totalHeight = Math.max(260, levels.length * rowHeight + 40);
    svg.setAttribute('width', String(totalWidth));
    svg.setAttribute('height', String(totalHeight));
    svg.innerHTML = '';

    const coords = new Map();
    for (let lvl = levels.length - 1; lvl >= 0; lvl -= 1) {
      const y = 36 + lvl * rowHeight;
      for (const node of levels[lvl]) {
        const w = Math.max(54, node.keys.length * cellW + 14);
        let cx;
        if (node.isLeaf) {
          cx = leafPositions.get(node.id).x;
        } else {
          const firstChild = coords.get(node.children[0].id);
          const lastChild = coords.get(node.children[node.children.length - 1].id);
          cx = (firstChild.cx + lastChild.cx) / 2;
        }
        coords.set(node.id, { cx, y, w });
      }
    }

    const ns = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs) => {
      const node = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, String(v));
      }
      return node;
    };

    // Parent -> child edges
    for (const level of levels) {
      for (const node of level) {
        if (node.isLeaf) continue;
        const p = coords.get(node.id);
        for (const child of node.children) {
          const c = coords.get(child.id);
          const highlighted = activePath.has(node.id) && activePath.has(child.id);
          svg.appendChild(
            el('line', {
              x1: p.cx,
              y1: p.y + nodeH,
              x2: c.cx,
              y2: c.y,
              stroke: highlighted ? '#fbbf24' : '#334155',
              'stroke-width': highlighted ? 2.5 : 1.5,
            })
          );
        }
      }
    }

    // Leaf linked-list arrows
    for (let i = 0; i < leafLevel.length - 1; i += 1) {
      const left = coords.get(leafLevel[i].id);
      const right = coords.get(leafLevel[i + 1].id);
      const y = left.y + nodeH / 2;
      svg.appendChild(
        el('line', {
          x1: left.cx + left.w / 2,
          y1: y,
          x2: right.cx - right.w / 2 - 4,
          y2: y,
          stroke: '#34d399',
          'stroke-dasharray': '4 3',
          'stroke-width': 1.5,
        })
      );
    }

    // Node boxes
    for (const level of levels) {
      for (const node of level) {
        const { cx, y, w } = coords.get(node.id);
        const x = cx - w / 2;
        const active = activePath.has(node.id);
        const fill = active ? '#453214' : node.isLeaf ? '#12382f' : '#1e3a5f';
        const stroke = active ? '#fbbf24' : node.isLeaf ? '#34d399' : '#38bdf8';

        svg.appendChild(
          el('rect', {
            x,
            y,
            width: w,
            height: nodeH,
            rx: 7,
            fill,
            stroke,
            'stroke-width': active ? 2.2 : 1.4,
          })
        );

        const label = node.keys.length > 0 ? node.keys.join(' | ') : 'empty';
        const text = el('text', {
          x: cx,
          y: y + 23,
          'text-anchor': 'middle',
          fill: '#f8fafc',
          'font-size': 13,
          'font-family': 'ui-monospace, monospace',
        });
        text.textContent = label;
        svg.appendChild(text);
      }
    }
  }

  function refresh() {
    updateMetrics();
    renderTree();
  }

  function seedInitial() {
    tree = new BPlusTree(Number(orderSelect.value));
    activePath = new Set();
    for (const k of [10, 20, 5, 15, 30, 40, 35, 50]) {
      tree.insert(k, `row_${k}`);
    }
    appendTrace(['Initialized order-' + tree.order + ' B+ Tree with sample keys']);
    refresh();
  }

  document.getElementById('btn-insert').addEventListener('click', () => {
    const key = Number(keyInput.value);
    if (!Number.isInteger(key)) return;
    const res = tree.insert(key, valInput.value || `row_${key}`);
    activePath = new Set(res.path);
    rangeOutput.classList.add('hidden');
    appendTrace(res.trace);
    refresh();
  });

  document.getElementById('btn-delete').addEventListener('click', () => {
    const key = Number(keyInput.value);
    if (!Number.isInteger(key)) return;
    const res = tree.delete(key);
    activePath = new Set();
    rangeOutput.classList.add('hidden');
    appendTrace(res.trace);
    refresh();
  });

  document.getElementById('btn-search').addEventListener('click', () => {
    const key = Number(keyInput.value);
    if (!Number.isInteger(key)) return;
    const res = tree.search(key);
    activePath = new Set(res.path);
    rangeOutput.classList.add('hidden');
    appendTrace([
      res.found
        ? `Search(${key}) -> FOUND (${res.value}) in ${res.leafId}`
        : `Search(${key}) -> NOT FOUND (ended at ${res.leafId})`,
    ]);
    refresh();
  });

  document.getElementById('btn-range').addEventListener('click', () => {
    const lo = Number(rangeStart.value);
    const hi = Number(rangeEnd.value);
    if (!Number.isInteger(lo) || !Number.isInteger(hi)) return;
    const res = tree.rangeQuery(lo, hi);
    activePath = new Set(res.path);
    rangeOutput.textContent =
      `Range [${Math.min(lo, hi)}, ${Math.max(lo, hi)}]: ` +
      (res.results.length
        ? res.results.map((r) => `${r.key}:${r.value}`).join(', ')
        : '(no keys)');
    rangeOutput.classList.remove('hidden');
    appendTrace([`RangeQuery(${lo}, ${hi}) -> ${res.results.length} hit(s) across ${res.visitedLeaves.length} leaf(ves)`]);
    refresh();
  });

  document.getElementById('btn-preset-seq').addEventListener('click', () => {
    tree = new BPlusTree(Number(orderSelect.value));
    activePath = new Set();
    for (let k = 1; k <= 12; k += 1) {
      tree.insert(k * 5, `row_${k * 5}`);
    }
    appendTrace(['Loaded sequential keys 5..60']);
    refresh();
  });

  document.getElementById('btn-preset-rand').addEventListener('click', () => {
    const inserted = [];
    for (let i = 0; i < 10; i += 1) {
      const k = Math.floor(Math.random() * 99) + 1;
      tree.insert(k, `row_${k}`);
      inserted.push(k);
    }
    activePath = new Set();
    appendTrace([`Inserted 10 random keys: [${inserted.join(', ')}]`]);
    refresh();
  });

  document.getElementById('btn-clear').addEventListener('click', () => {
    tree = new BPlusTree(Number(orderSelect.value));
    activePath = new Set();
    rangeOutput.classList.add('hidden');
    appendTrace([`Reset empty order-${tree.order} B+ Tree`]);
    refresh();
  });

  orderSelect.addEventListener('change', seedInitial);

  seedInitial();
})();
