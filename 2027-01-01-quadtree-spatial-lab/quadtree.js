(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QuadtreeLab = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EPS = 1e-9;

  class Rect {
    constructor(x, y, w, h) {
      this.x = x;
      this.y = y;
      this.w = w;
      this.h = h;
    }

    get right() {
      return this.x + this.w;
    }

    get bottom() {
      return this.y + this.h;
    }

    contains(px, py) {
      return (
        px >= this.x - EPS &&
        px <= this.x + this.w + EPS &&
        py >= this.y - EPS &&
        py <= this.y + this.h + EPS
      );
    }

    intersectsRect(other) {
      return !(
        other.x > this.right + EPS ||
        other.right < this.x - EPS ||
        other.y > this.bottom + EPS ||
        other.bottom < this.y - EPS
      );
    }

    minDistSq(px, py) {
      let dx = 0;
      if (px < this.x) dx = this.x - px;
      else if (px > this.right) dx = px - this.right;

      let dy = 0;
      if (py < this.y) dy = this.y - py;
      else if (py > this.bottom) dy = py - this.bottom;

      return dx * dx + dy * dy;
    }

    intersectsCircle(cx, cy, r) {
      return this.minDistSq(cx, cy) <= r * r + EPS;
    }
  }

  class MinHeap {
    constructor(compareFn) {
      this.data = [];
      this.compare = compareFn;
    }

    get size() {
      return this.data.length;
    }

    push(item) {
      this.data.push(item);
      this._siftUp(this.data.length - 1);
    }

    pop() {
      if (this.data.length === 0) return undefined;
      const top = this.data[0];
      const last = this.data.pop();
      if (this.data.length > 0) {
        this.data[0] = last;
        this._siftDown(0);
      }
      return top;
    }

    _siftUp(idx) {
      while (idx > 0) {
        const parent = (idx - 1) >> 1;
        if (this.compare(this.data[idx], this.data[parent]) < 0) {
          const tmp = this.data[idx];
          this.data[idx] = this.data[parent];
          this.data[parent] = tmp;
          idx = parent;
        } else {
          break;
        }
      }
    }

    _siftDown(idx) {
      const n = this.data.length;
      while (true) {
        let smallest = idx;
        const left = idx * 2 + 1;
        const right = idx * 2 + 2;
        if (left < n && this.compare(this.data[left], this.data[smallest]) < 0) {
          smallest = left;
        }
        if (right < n && this.compare(this.data[right], this.data[smallest]) < 0) {
          smallest = right;
        }
        if (smallest !== idx) {
          const tmp = this.data[idx];
          this.data[idx] = this.data[smallest];
          this.data[smallest] = tmp;
          idx = smallest;
        } else {
          break;
        }
      }
    }
  }

  class QuadtreeNode {
    constructor(id, bounds, depth, quadrantLabel = 'ROOT') {
      this.id = id;
      this.bounds = bounds;
      this.depth = depth;
      this.quadrantLabel = quadrantLabel;
      this.points = [];
      this.children = null; // [nw, ne, sw, se]
    }

    get isLeaf() {
      return this.children === null;
    }
  }

  class Quadtree {
    /**
     * @param {Rect|{x:number,y:number,w:number,h:number}} bounds
     * @param {{capacity?: number, maxDepth?: number}} [options]
     */
    constructor(bounds, options = {}) {
      const rect =
        bounds instanceof Rect
          ? bounds
          : new Rect(bounds.x, bounds.y, bounds.w, bounds.h);
      if (rect.w <= 0 || rect.h <= 0) {
        throw new Error('Quadtree bounds width and height must be positive');
      }
      const capacity = options.capacity ?? 4;
      const maxDepth = options.maxDepth ?? 10;
      if (!Number.isInteger(capacity) || capacity < 1) {
        throw new Error('Quadtree capacity must be an integer >= 1');
      }
      if (!Number.isInteger(maxDepth) || maxDepth < 1) {
        throw new Error('Quadtree maxDepth must be an integer >= 1');
      }

      this.bounds = rect;
      this.capacity = capacity;
      this.maxDepth = maxDepth;
      this._nextNodeId = 1;
      this._nextPointId = 1;
      this.root = new QuadtreeNode(`q-${this._nextNodeId++}`, rect, 0, 'ROOT');
      this.size = 0;
    }

    insert(point) {
      if (
        !point ||
        typeof point.x !== 'number' ||
        typeof point.y !== 'number' ||
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y)
      ) {
        throw new Error('Point must have finite numeric x and y coordinates');
      }
      if (!this.bounds.contains(point.x, point.y)) {
        return { inserted: false, reason: 'out_of_bounds', pathNodeIds: [], splitOccurred: false };
      }

      const stored = {
        id: point.id !== undefined ? point.id : `pt-${this._nextPointId++}`,
        x: point.x,
        y: point.y,
        label: point.label || null,
        vx: point.vx || 0,
        vy: point.vy || 0,
      };

      const trace = { pathNodeIds: [], splitOccurred: false };
      const ok = this._insertInto(this.root, stored, trace);
      if (ok) {
        this.size += 1;
      }
      return {
        inserted: ok,
        point: ok ? stored : null,
        pathNodeIds: trace.pathNodeIds,
        splitOccurred: trace.splitOccurred,
      };
    }

    _insertInto(node, point, trace) {
      trace.pathNodeIds.push(node.id);

      if (node.isLeaf) {
        if (node.points.length < this.capacity || node.depth >= this.maxDepth) {
          node.points.push(point);
          return true;
        }
        this._subdivide(node);
        trace.splitOccurred = true;
      }

      const child = this._selectQuadrant(node, point.x, point.y);
      return this._insertInto(child, point, trace);
    }

    _subdivide(node) {
      const { x, y, w, h } = node.bounds;
      const hw = w / 2;
      const hh = h / 2;
      const d = node.depth + 1;

      const nw = new QuadtreeNode(`q-${this._nextNodeId++}`, new Rect(x, y, hw, hh), d, 'NW');
      const ne = new QuadtreeNode(`q-${this._nextNodeId++}`, new Rect(x + hw, y, hw, hh), d, 'NE');
      const sw = new QuadtreeNode(`q-${this._nextNodeId++}`, new Rect(x, y + hh, hw, hh), d, 'SW');
      const se = new QuadtreeNode(`q-${this._nextNodeId++}`, new Rect(x + hw, y + hh, hw, hh), d, 'SE');

      node.children = [nw, ne, sw, se];
      const existing = node.points;
      node.points = [];

      for (const pt of existing) {
        const target = this._selectQuadrant(node, pt.x, pt.y);
        target.points.push(pt);
      }
    }

    _selectQuadrant(node, px, py) {
      const midX = node.bounds.x + node.bounds.w / 2;
      const midY = node.bounds.y + node.bounds.h / 2;
      const isEast = px >= midX;
      const isSouth = py >= midY;
      // [0: NW, 1: NE, 2: SW, 3: SE]
      const index = (isSouth ? 2 : 0) + (isEast ? 1 : 0);
      return node.children[index];
    }

    removePoint(id) {
      const removed = this._removeFrom(this.root, id);
      if (removed.found) {
        this.size -= 1;
      }
      return removed;
    }

    _removeFrom(node, id) {
      if (node.isLeaf) {
        const idx = node.points.findIndex((p) => p.id === id);
        if (idx === -1) return { found: false, collapsed: false };
        const [point] = node.points.splice(idx, 1);
        return { found: true, point, collapsed: false };
      }

      let result = { found: false, collapsed: false };
      for (const child of node.children) {
        const res = this._removeFrom(child, id);
        if (res.found) {
          result = res;
          break;
        }
      }

      if (result.found && this._tryCollapse(node)) {
        result.collapsed = true;
      }
      return result;
    }

    _tryCollapse(node) {
      if (node.isLeaf) return false;
      if (!node.children.every((c) => c.isLeaf)) return false;

      const total = node.children.reduce((acc, c) => acc + c.points.length, 0);
      if (total > this.capacity) return false;

      const merged = [];
      for (const c of node.children) {
        for (const pt of c.points) merged.push(pt);
      }
      node.points = merged;
      node.children = null;
      return true;
    }

    queryRect(rectInput) {
      const range =
        rectInput instanceof Rect
          ? rectInput
          : new Rect(rectInput.x, rectInput.y, rectInput.w, rectInput.h);
      const found = [];
      const visitedNodeIds = [];
      const prunedNodeIds = [];
      let pointChecks = 0;

      const visit = (node) => {
        if (!node.bounds.intersectsRect(range)) {
          prunedNodeIds.push(node.id);
          return;
        }
        visitedNodeIds.push(node.id);
        if (node.isLeaf) {
          for (const pt of node.points) {
            pointChecks += 1;
            if (range.contains(pt.x, pt.y)) {
              found.push(pt);
            }
          }
        } else {
          for (const child of node.children) {
            visit(child);
          }
        }
      };

      visit(this.root);
      return {
        points: found,
        visitedNodeIds,
        prunedNodeIds,
        pointChecks,
        bruteForceChecks: this.size,
      };
    }

    queryCircle(cx, cy, radius) {
      if (radius < 0 || !Number.isFinite(radius)) {
        throw new Error('Radius must be a finite non-negative number');
      }
      const rSq = radius * radius;
      const found = [];
      const visitedNodeIds = [];
      const prunedNodeIds = [];
      let pointChecks = 0;

      const visit = (node) => {
        if (!node.bounds.intersectsCircle(cx, cy, radius)) {
          prunedNodeIds.push(node.id);
          return;
        }
        visitedNodeIds.push(node.id);
        if (node.isLeaf) {
          for (const pt of node.points) {
            pointChecks += 1;
            const dx = pt.x - cx;
            const dy = pt.y - cy;
            if (dx * dx + dy * dy <= rSq + EPS) {
              found.push(pt);
            }
          }
        } else {
          for (const child of node.children) {
            visit(child);
          }
        }
      };

      visit(this.root);
      return {
        points: found,
        visitedNodeIds,
        prunedNodeIds,
        pointChecks,
        bruteForceChecks: this.size,
      };
    }

    /**
     * Best-first branch-and-bound k-Nearest Neighbors search.
     * Orders candidate nodes and points by minimum squared Euclidean distance.
     */
    queryKNN(px, py, k = 5) {
      if (!Number.isInteger(k) || k < 0) {
        throw new Error('k must be a non-negative integer');
      }
      if (k === 0 || this.size === 0) {
        return {
          results: [],
          visitedNodeIds: [],
          prunedNodeIds: [],
          pointChecks: 0,
          bruteForceChecks: this.size,
          searchRadius: 0,
        };
      }

      const pq = new MinHeap((a, b) => a.distSq - b.distSq);
      pq.push({ type: 'node', node: this.root, distSq: this.root.bounds.minDistSq(px, py) });

      const results = [];
      const visitedNodeIds = [];
      const prunedNodeIds = [];
      let pointChecks = 0;
      let worstAcceptedDistSq = Infinity;

      while (pq.size > 0) {
        const entry = pq.pop();

        if (results.length >= k && entry.distSq > worstAcceptedDistSq + EPS) {
          if (entry.type === 'node') {
            prunedNodeIds.push(entry.node.id);
          }
          continue;
        }

        if (entry.type === 'point') {
          results.push({
            point: entry.point,
            distSq: entry.distSq,
            dist: Math.sqrt(entry.distSq),
          });
          if (results.length === k) {
            worstAcceptedDistSq = entry.distSq;
          }
          continue;
        }

        const node = entry.node;
        visitedNodeIds.push(node.id);

        if (node.isLeaf) {
          for (const pt of node.points) {
            pointChecks += 1;
            const dx = pt.x - px;
            const dy = pt.y - py;
            const dSq = dx * dx + dy * dy;
            if (results.length < k || dSq <= worstAcceptedDistSq + EPS) {
              pq.push({ type: 'point', point: pt, distSq: dSq });
            }
          }
        } else {
          for (const child of node.children) {
            const cDistSq = child.bounds.minDistSq(px, py);
            if (results.length >= k && cDistSq > worstAcceptedDistSq + EPS) {
              prunedNodeIds.push(child.id);
            } else {
              pq.push({ type: 'node', node: child, distSq: cDistSq });
            }
          }
        }
      }

      const searchRadius = results.length > 0 ? results[results.length - 1].dist : 0;
      return {
        results,
        visitedNodeIds,
        prunedNodeIds,
        pointChecks,
        bruteForceChecks: this.size,
        searchRadius,
      };
    }

    findCollisions(radius) {
      const pairs = [];
      const points = this.getAllPoints();
      const seen = new Set();
      let totalPointChecks = 0;

      for (const pt of points) {
        const res = this.queryCircle(pt.x, pt.y, radius);
        totalPointChecks += res.pointChecks;
        for (const other of res.points) {
          if (other.id === pt.id) continue;
          const key = pt.id < other.id ? `${pt.id}|${other.id}` : `${other.id}|${pt.id}`;
          if (!seen.has(key)) {
            seen.add(key);
            pairs.push([pt, other]);
          }
        }
      }

      return {
        pairs,
        pointChecks: totalPointChecks,
        bruteForceChecks: (points.length * (points.length - 1)) / 2,
      };
    }

    getAllPoints() {
      const out = [];
      const walk = (node) => {
        if (node.isLeaf) {
          for (const pt of node.points) out.push(pt);
        } else {
          for (const c of node.children) walk(c);
        }
      };
      walk(this.root);
      return out;
    }

    getAllNodes() {
      const out = [];
      const walk = (node) => {
        out.push(node);
        if (!node.isLeaf) {
          for (const c of node.children) walk(c);
        }
      };
      walk(this.root);
      return out;
    }

    getStats() {
      let totalNodes = 0;
      let leafNodes = 0;
      let internalNodes = 0;
      let maxDepth = 0;
      let emptyLeaves = 0;
      let leafPointSum = 0;

      const walk = (node) => {
        totalNodes += 1;
        if (node.depth > maxDepth) maxDepth = node.depth;
        if (node.isLeaf) {
          leafNodes += 1;
          leafPointSum += node.points.length;
          if (node.points.length === 0) emptyLeaves += 1;
        } else {
          internalNodes += 1;
          for (const c of node.children) walk(c);
        }
      };
      walk(this.root);

      return {
        size: this.size,
        totalNodes,
        leafNodes,
        internalNodes,
        maxDepth,
        emptyLeaves,
        avgLeafFill: leafNodes > 0 ? leafPointSum / leafNodes : 0,
      };
    }

    validateInvariants() {
      const violations = [];
      let countedPoints = 0;

      const checkNode = (node) => {
        if (node.depth > this.maxDepth) {
          violations.push(`Node ${node.id} exceeds maxDepth ${this.maxDepth}`);
        }
        if (node.isLeaf) {
          if (node.points.length > this.capacity && node.depth < this.maxDepth) {
            violations.push(
              `Leaf ${node.id} at depth ${node.depth} has ${node.points.length} > capacity ${this.capacity}`
            );
          }
          for (const pt of node.points) {
            countedPoints += 1;
            if (!node.bounds.contains(pt.x, pt.y)) {
              violations.push(`Point ${pt.id} (${pt.x},${pt.y}) outside leaf ${node.id} bounds`);
            }
          }
        } else {
          if (node.points.length !== 0) {
            violations.push(`Internal node ${node.id} still holds ${node.points.length} points`);
          }
          if (!Array.isArray(node.children) || node.children.length !== 4) {
            violations.push(`Internal node ${node.id} does not have exactly 4 children`);
            return;
          }
          const hw = node.bounds.w / 2;
          const hh = node.bounds.h / 2;
          for (const child of node.children) {
            if (child.depth !== node.depth + 1) {
              violations.push(`Child ${child.id} depth mismatch`);
            }
            if (
              Math.abs(child.bounds.w - hw) > EPS ||
              Math.abs(child.bounds.h - hh) > EPS
            ) {
              violations.push(`Child ${child.id} dimensions do not halve parent ${node.id}`);
            }
            checkNode(child);
          }
        }
      };

      checkNode(this.root);
      if (countedPoints !== this.size) {
        violations.push(`Point count mismatch: counted ${countedPoints}, size ${this.size}`);
      }

      return { ok: violations.length === 0, violations };
    }
  }

  function createRng(seed = 42) {
    let state = seed >>> 0;
    return function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function generatePreset(name, bounds, count = 140, seed = 20270101) {
    const rng = createRng(seed);
    const pts = [];
    const pad = Math.min(bounds.w, bounds.h) * 0.04;
    const minX = bounds.x + pad;
    const maxX = bounds.x + bounds.w - pad;
    const minY = bounds.y + pad;
    const maxY = bounds.y + bounds.h - pad;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    if (name === 'clustered-cities') {
      const centers = [
        [bounds.x + bounds.w * 0.25, bounds.y + bounds.h * 0.28],
        [bounds.x + bounds.w * 0.72, bounds.y + bounds.h * 0.24],
        [bounds.x + bounds.w * 0.65, bounds.y + bounds.h * 0.72],
        [bounds.x + bounds.w * 0.28, bounds.y + bounds.h * 0.76],
        [bounds.x + bounds.w * 0.49, bounds.y + bounds.h * 0.48],
      ];
      for (let i = 0; i < count; i += 1) {
        const [cx, cy] = centers[i % centers.length];
        const angle = rng() * Math.PI * 2;
        const radius = (rng() + rng()) * Math.min(bounds.w, bounds.h) * 0.09;
        const x = clamp(cx + Math.cos(angle) * radius, minX, maxX);
        const y = clamp(cy + Math.sin(angle) * radius, minY, maxY);
        pts.push({
          x,
          y,
          vx: (rng() - 0.5) * 1.4,
          vy: (rng() - 0.5) * 1.4,
        });
      }
    } else if (name === 'galaxy-spiral') {
      const cx = bounds.x + bounds.w * 0.5;
      const cy = bounds.y + bounds.h * 0.5;
      const maxR = Math.min(bounds.w, bounds.h) * 0.43;
      const arms = 3;
      for (let i = 0; i < count; i += 1) {
        const t = (i / count);
        const arm = i % arms;
        const baseAngle = t * Math.PI * 4.5 + (arm * Math.PI * 2) / arms;
        const r = Math.pow(t, 0.75) * maxR;
        const jitter = (rng() - 0.5) * 26;
        const x = clamp(cx + Math.cos(baseAngle) * r + jitter, minX, maxX);
        const y = clamp(cy + Math.sin(baseAngle) * r + (rng() - 0.5) * 26, minY, maxY);
        pts.push({
          x,
          y,
          vx: (rng() - 0.5) * 1.2,
          vy: (rng() - 0.5) * 1.2,
        });
      }
    } else if (name === 'diagonal-corridor') {
      for (let i = 0; i < count; i += 1) {
        const t = rng();
        const spread = (rng() + rng() - 1) * Math.min(bounds.w, bounds.h) * 0.1;
        const x = clamp(minX + t * (maxX - minX) + spread, minX, maxX);
        const y = clamp(minY + t * (maxY - minY) - spread * 0.6, minY, maxY);
        pts.push({
          x,
          y,
          vx: (rng() - 0.5) * 1.3,
          vy: (rng() - 0.5) * 1.3,
        });
      }
    } else {
      // uniform-random
      for (let i = 0; i < count; i += 1) {
        pts.push({
          x: minX + rng() * (maxX - minX),
          y: minY + rng() * (maxY - minY),
          vx: (rng() - 0.5) * 1.5,
          vy: (rng() - 0.5) * 1.5,
        });
      }
    }

    return pts;
  }

  return {
    Rect,
    QuadtreeNode,
    Quadtree,
    createRng,
    generatePreset,
  };
});
