(function () {
  'use strict';

  const { Rect, Quadtree, generatePreset } = window.QuadtreeLab;

  const WORLD_W = 840;
  const WORLD_H = 560;
  const COLLISION_RADIUS = 16;

  const canvas = document.getElementById('spatialCanvas');
  const ctx = canvas.getContext('2d');

  const modeButtons = document.getElementById('modeButtons');
  const modeHint = document.getElementById('modeHint');
  const presetSelect = document.getElementById('presetSelect');
  const loadPresetBtn = document.getElementById('loadPresetBtn');
  const addBatchBtn = document.getElementById('addBatchBtn');
  const clearBtn = document.getElementById('clearBtn');

  const capacitySlider = document.getElementById('capacitySlider');
  const depthSlider = document.getElementById('depthSlider');
  const kSlider = document.getElementById('kSlider');
  const capacityValue = document.getElementById('capacityValue');
  const depthSliderValue = document.getElementById('depthSliderValue');
  const kValue = document.getElementById('kValue');

  const showGridCheck = document.getElementById('showGridCheck');
  const showPrunedCheck = document.getElementById('showPrunedCheck');
  const animateCheck = document.getElementById('animateCheck');

  const invariantPill = document.getElementById('invariantPill');
  const statPoints = document.getElementById('statPoints');
  const statNodes = document.getElementById('statNodes');
  const statDepth = document.getElementById('statDepth');
  const statFill = document.getElementById('statFill');
  const statVisitPrune = document.getElementById('statVisitPrune');
  const statChecks = document.getElementById('statChecks');
  const statSpeedup = document.getElementById('statSpeedup');
  const treeList = document.getElementById('treeList');
  const traceLog = document.getElementById('traceLog');

  const HINTS = {
    insert: 'Click or drag on canvas to insert spatial points',
    rect: 'Drag a bounding box to run a spatial rectangle range query',
    circle: 'Move cursor or drag to adjust circular range query',
    knn: 'Move cursor across canvas to inspect live branch-and-bound k-NN',
    delete: 'Click near any point to delete it and collapse empty quadrants',
  };

  const state = {
    mode: 'insert',
    capacity: 4,
    maxDepth: 9,
    k: 5,
    qt: new Quadtree(new Rect(0, 0, WORLD_W, WORLD_H), { capacity: 4, maxDepth: 9 }),
    pointsCache: [],
    spotlightNodeId: null,
    activeQuery: null,
    queryResult: null,
    collisionResult: null,
    pointerDown: false,
    dragStart: null,
    lastInsertPos: null,
    animating: false,
    rafId: null,
  };

  function logTrace(msg) {
    const li = document.createElement('li');
    li.textContent = msg;
    traceLog.prepend(li);
    while (traceLog.children.length > 18) {
      traceLog.removeChild(traceLog.lastChild);
    }
  }

  function rebuildTree(points) {
    state.qt = new Quadtree(new Rect(0, 0, WORLD_W, WORLD_H), {
      capacity: state.capacity,
      maxDepth: state.maxDepth,
    });
    for (const p of points) {
      state.qt.insert(p);
    }
    state.pointsCache = state.qt.getAllPoints();
    refreshQuery();
    updateInspector();
    render();
  }

  function loadPreset(name) {
    const pts = generatePreset(name, new Rect(0, 0, WORLD_W, WORLD_H), 140, Date.now() & 0xffff);
    rebuildTree(pts);
    logTrace(`Loaded "${name}" preset (${state.qt.size} points, cap=${state.capacity})`);
  }

  function addRandomBatch(count) {
    const pts = generatePreset('uniform-random', new Rect(0, 0, WORLD_W, WORLD_H), count, Date.now() & 0xffff);
    let splits = 0;
    for (const p of pts) {
      const res = state.qt.insert(p);
      if (res.splitOccurred) splits += 1;
    }
    state.pointsCache = state.qt.getAllPoints();
    refreshQuery();
    updateInspector();
    render();
    logTrace(`Inserted +${count} random points (${splits} quadrant splits)`);
  }

  function canvasCoords(evt) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = WORLD_W / rect.width;
    const scaleY = WORLD_H / rect.height;
    return {
      x: Math.max(0, Math.min(WORLD_W, (evt.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(WORLD_H, (evt.clientY - rect.top) * scaleY)),
    };
  }

  function refreshQuery() {
    state.collisionResult = state.animating ? state.qt.findCollisions(COLLISION_RADIUS) : null;
    if (!state.activeQuery) {
      state.queryResult = null;
      return;
    }

    if (state.activeQuery.type === 'rect') {
      state.queryResult = state.qt.queryRect(state.activeQuery.rect);
    } else if (state.activeQuery.type === 'circle') {
      const { cx, cy, r } = state.activeQuery;
      state.queryResult = state.qt.queryCircle(cx, cy, r);
    } else if (state.activeQuery.type === 'knn') {
      const { x, y } = state.activeQuery;
      state.queryResult = state.qt.queryKNN(x, y, state.k);
    }
  }

  function updateInspector() {
    const stats = state.qt.getStats();
    const inv = state.qt.validateInvariants();

    invariantPill.textContent = inv.ok ? 'Invariants: Valid' : `Invariants: ${inv.violations.length} Error(s)`;
    invariantPill.classList.toggle('invalid', !inv.ok);

    statPoints.textContent = String(stats.size);
    statNodes.textContent = `${stats.internalNodes} / ${stats.leafNodes}`;
    statDepth.textContent = String(stats.maxDepth);
    statFill.textContent = stats.avgLeafFill.toFixed(1);

    const qr = state.queryResult;
    if (qr) {
      statVisitPrune.textContent = `${qr.visitedNodeIds.length} / ${qr.prunedNodeIds.length}`;
      statChecks.textContent = `${qr.pointChecks} / ${qr.bruteForceChecks}`;
      if (qr.pointChecks > 0 && qr.bruteForceChecks > 0) {
        const ratio = qr.bruteForceChecks / qr.pointChecks;
        statSpeedup.textContent = `${ratio.toFixed(2)}x fewer distance checks`;
      } else {
        statSpeedup.textContent = qr.bruteForceChecks > 0 ? 'Pruned at upper quadrant' : '—';
      }
    } else if (state.collisionResult) {
      const cr = state.collisionResult;
      statVisitPrune.textContent = `${cr.pairs.length} pairs`;
      statChecks.textContent = `${cr.pointChecks} / ${cr.bruteForceChecks}`;
      const ratio = cr.pointChecks > 0 ? cr.bruteForceChecks / cr.pointChecks : 1;
      statSpeedup.textContent = `${ratio.toFixed(2)}x collision speedup`;
    } else {
      statVisitPrune.textContent = '—';
      statChecks.textContent = '—';
      statSpeedup.textContent = 'Run a spatial query to measure pruning';
    }

    const visitedSet = new Set(qr ? qr.visitedNodeIds : []);
    const prunedSet = new Set(qr ? qr.prunedNodeIds : []);
    const nodes = state.qt.getAllNodes();
    treeList.innerHTML = '';

    const renderCount = Math.min(nodes.length, 160);
    for (let i = 0; i < renderCount; i += 1) {
      const node = nodes[i];
      const row = document.createElement('div');
      row.className = 'tree-row';
      if (visitedSet.has(node.id)) row.classList.add('visited');
      if (prunedSet.has(node.id)) row.classList.add('pruned');

      const indent = '  '.repeat(node.depth);
      const label = node.isLeaf ? `Leaf(${node.points.length})` : 'Internal';
      const left = document.createElement('span');
      left.textContent = `${indent}${node.quadrantLabel} [d=${node.depth}]`;
      const right = document.createElement('span');
      right.textContent = label;
      row.appendChild(left);
      row.appendChild(right);

      row.addEventListener('mouseenter', () => {
        state.spotlightNodeId = node.id;
        render();
      });
      row.addEventListener('mouseleave', () => {
        state.spotlightNodeId = null;
        render();
      });
      treeList.appendChild(row);
    }
  }

  function render() {
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(WORLD_W * dpr);
    const targetH = Math.round(WORLD_H * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#080d16';
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    const qr = state.queryResult;
    const visitedSet = new Set(qr ? qr.visitedNodeIds : []);
    const prunedSet = new Set(qr ? qr.prunedNodeIds : []);

    // Draw quadrant cells
    const nodes = state.qt.getAllNodes();
    for (const node of nodes) {
      const { x, y, w, h } = node.bounds;

      if (showPrunedCheck.checked && prunedSet.has(node.id)) {
        ctx.fillStyle = 'rgba(248, 113, 113, 0.11)';
        ctx.fillRect(x, y, w, h);
      } else if (node.isLeaf && visitedSet.has(node.id)) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
        ctx.fillRect(x, y, w, h);
      }

      if (state.spotlightNodeId === node.id) {
        ctx.fillStyle = 'rgba(251, 191, 36, 0.18)';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w, h);
      } else if (showGridCheck.checked) {
        ctx.strokeStyle = visitedSet.has(node.id)
          ? 'rgba(56, 189, 248, 0.45)'
          : 'rgba(148, 163, 184, 0.18)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, w, h);
      }
    }

    // Draw active query geometry
    const matchedIds = new Set();
    if (state.activeQuery && qr) {
      if (state.activeQuery.type === 'rect') {
        const r = state.activeQuery.rect;
        ctx.fillStyle = 'rgba(52, 211, 153, 0.12)';
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2;
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        for (const pt of qr.points) matchedIds.add(pt.id);
      } else if (state.activeQuery.type === 'circle') {
        const { cx, cy, r } = state.activeQuery;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(52, 211, 153, 0.12)';
        ctx.fill();
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2;
        ctx.stroke();
        for (const pt of qr.points) matchedIds.add(pt.id);
      } else if (state.activeQuery.type === 'knn') {
        const { x, y } = state.activeQuery;
        if (qr.searchRadius > 0) {
          ctx.beginPath();
          ctx.arc(x, y, qr.searchRadius, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
          ctx.setLineDash([5, 5]);
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.setLineDash([]);
        }
        for (const item of qr.results) {
          matchedIds.add(item.point.id);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(item.point.x, item.point.y);
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.65)';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#fbbf24';
        ctx.fill();
      }
    }

    // Draw collision pairs when animating
    const collidingIds = new Set();
    if (state.collisionResult) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
      ctx.lineWidth = 1.5;
      for (const [a, b] of state.collisionResult.pairs) {
        collidingIds.add(a.id);
        collidingIds.add(b.id);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

    // Draw points
    for (const pt of state.pointsCache) {
      const isMatched = matchedIds.has(pt.id);
      const isColliding = collidingIds.has(pt.id);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, isMatched ? 4.8 : 3.4, 0, Math.PI * 2);
      if (isMatched) {
        ctx.fillStyle = '#34d399';
      } else if (isColliding) {
        ctx.fillStyle = '#fbbf24';
      } else {
        ctx.fillStyle = '#7dd3fc';
      }
      ctx.fill();
    }

    ctx.restore();
  }

  function stepAnimation() {
    if (!state.animating) return;
    for (const pt of state.pointsCache) {
      pt.x += pt.vx;
      pt.y += pt.vy;
      if (pt.x < 6 || pt.x > WORLD_W - 6) {
        pt.vx *= -1;
        pt.x = Math.max(6, Math.min(WORLD_W - 6, pt.x));
      }
      if (pt.y < 6 || pt.y > WORLD_H - 6) {
        pt.vy *= -1;
        pt.y = Math.max(6, Math.min(WORLD_H - 6, pt.y));
      }
    }
    rebuildTree(state.pointsCache);
    state.rafId = requestAnimationFrame(stepAnimation);
  }

  // Event listeners
  modeButtons.addEventListener('click', (evt) => {
    const btn = evt.target.closest('button[data-mode]');
    if (!btn) return;
    state.mode = btn.dataset.mode;
    for (const b of modeButtons.querySelectorAll('button')) {
      b.classList.toggle('active', b === btn);
    }
    modeHint.textContent = HINTS[state.mode];
    if (state.mode === 'insert' || state.mode === 'delete') {
      state.activeQuery = null;
      state.queryResult = null;
      updateInspector();
      render();
    }
  });

  loadPresetBtn.addEventListener('click', () => loadPreset(presetSelect.value));
  addBatchBtn.addEventListener('click', () => addRandomBatch(40));
  clearBtn.addEventListener('click', () => {
    state.activeQuery = null;
    state.queryResult = null;
    rebuildTree([]);
    logTrace('Cleared all points');
  });

  capacitySlider.addEventListener('input', () => {
    state.capacity = Number(capacitySlider.value);
    capacityValue.textContent = String(state.capacity);
    rebuildTree(state.pointsCache);
  });

  depthSlider.addEventListener('input', () => {
    state.maxDepth = Number(depthSlider.value);
    depthSliderValue.textContent = String(state.maxDepth);
    rebuildTree(state.pointsCache);
  });

  kSlider.addEventListener('input', () => {
    state.k = Number(kSlider.value);
    kValue.textContent = String(state.k);
    if (state.activeQuery && state.activeQuery.type === 'knn') {
      refreshQuery();
      updateInspector();
      render();
    }
  });

  showGridCheck.addEventListener('change', render);
  showPrunedCheck.addEventListener('change', render);

  animateCheck.addEventListener('change', () => {
    state.animating = animateCheck.checked;
    if (state.animating) {
      logTrace('Started live motion + quadtree collision sweep');
      state.rafId = requestAnimationFrame(stepAnimation);
    } else {
      if (state.rafId) cancelAnimationFrame(state.rafId);
      state.collisionResult = null;
      updateInspector();
      render();
      logTrace('Paused live motion');
    }
  });

  canvas.addEventListener('mousedown', (evt) => {
    const pos = canvasCoords(evt);
    state.pointerDown = true;
    state.dragStart = pos;

    if (state.mode === 'insert') {
      const res = state.qt.insert({
        x: pos.x,
        y: pos.y,
        vx: (Math.random() - 0.5) * 1.4,
        vy: (Math.random() - 0.5) * 1.4,
      });
      state.lastInsertPos = pos;
      state.pointsCache = state.qt.getAllPoints();
      updateInspector();
      render();
      logTrace(
        `Inserted (${pos.x.toFixed(0)}, ${pos.y.toFixed(0)})${res.splitOccurred ? ' -> split!' : ''}`
      );
    } else if (state.mode === 'delete') {
      const nearest = state.qt.queryKNN(pos.x, pos.y, 1);
      if (nearest.results.length > 0 && nearest.results[0].dist <= 16) {
        const target = nearest.results[0].point;
        const rem = state.qt.removePoint(target.id);
        state.pointsCache = state.qt.getAllPoints();
        updateInspector();
        render();
        logTrace(`Deleted point ${target.id}${rem.collapsed ? ' -> collapsed quadrant!' : ''}`);
      }
    } else if (state.mode === 'rect') {
      state.activeQuery = { type: 'rect', rect: new Rect(pos.x, pos.y, 1, 1) };
      refreshQuery();
      updateInspector();
      render();
    } else if (state.mode === 'circle') {
      state.activeQuery = { type: 'circle', cx: pos.x, cy: pos.y, r: 95 };
      refreshQuery();
      updateInspector();
      render();
    } else if (state.mode === 'knn') {
      state.activeQuery = { type: 'knn', x: pos.x, y: pos.y };
      refreshQuery();
      updateInspector();
      render();
    }
  });

  canvas.addEventListener('mousemove', (evt) => {
    const pos = canvasCoords(evt);

    if (state.mode === 'insert' && state.pointerDown && state.lastInsertPos) {
      const dx = pos.x - state.lastInsertPos.x;
      const dy = pos.y - state.lastInsertPos.y;
      if (dx * dx + dy * dy >= 18 * 18) {
        state.qt.insert({
          x: pos.x,
          y: pos.y,
          vx: (Math.random() - 0.5) * 1.4,
          vy: (Math.random() - 0.5) * 1.4,
        });
        state.lastInsertPos = pos;
        state.pointsCache = state.qt.getAllPoints();
        updateInspector();
        render();
      }
    } else if (state.mode === 'rect' && state.pointerDown && state.dragStart) {
      const x = Math.min(state.dragStart.x, pos.x);
      const y = Math.min(state.dragStart.y, pos.y);
      const w = Math.max(4, Math.abs(pos.x - state.dragStart.x));
      const h = Math.max(4, Math.abs(pos.y - state.dragStart.y));
      state.activeQuery = { type: 'rect', rect: new Rect(x, y, w, h) };
      refreshQuery();
      updateInspector();
      render();
    } else if (state.mode === 'circle') {
      if (state.pointerDown && state.dragStart) {
        const dx = pos.x - state.dragStart.x;
        const dy = pos.y - state.dragStart.y;
        state.activeQuery = {
          type: 'circle',
          cx: state.dragStart.x,
          cy: state.dragStart.y,
          r: Math.max(15, Math.hypot(dx, dy)),
        };
      } else {
        state.activeQuery = { type: 'circle', cx: pos.x, cy: pos.y, r: 95 };
      }
      refreshQuery();
      updateInspector();
      render();
    } else if (state.mode === 'knn') {
      state.activeQuery = { type: 'knn', x: pos.x, y: pos.y };
      refreshQuery();
      updateInspector();
      render();
    }
  });

  window.addEventListener('mouseup', () => {
    if (state.pointerDown && state.queryResult && state.activeQuery) {
      if (state.activeQuery.type === 'rect') {
        logTrace(
          `Rect query: ${state.queryResult.points.length} hits (${state.queryResult.pointChecks} checks vs ${state.queryResult.bruteForceChecks})`
        );
      } else if (state.activeQuery.type === 'circle') {
        logTrace(
          `Circle query: ${state.queryResult.points.length} hits (${state.queryResult.pointChecks} checks vs ${state.queryResult.bruteForceChecks})`
        );
      }
    }
    state.pointerDown = false;
    state.dragStart = null;
    state.lastInsertPos = null;
  });

  // Boot with clustered cities
  loadPreset('clustered-cities');
})();
