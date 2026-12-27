(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BPlusTreeEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  let nextNodeId = 1;

  class BPlusNode {
    constructor(isLeaf) {
      this.id = `node-${nextNodeId++}`;
      this.isLeaf = isLeaf;
      this.keys = [];
      // Leaf nodes store values aligned with keys; internal nodes store child BPlusNode references
      this.values = isLeaf ? [] : null;
      this.children = isLeaf ? null : [];
      this.next = null;
    }
  }

  class BPlusTree {
    /**
     * @param {number} order Maximum number of children per internal node (and max keys + 1). Must be >= 3.
     */
    constructor(order = 4) {
      if (!Number.isInteger(order) || order < 3) {
        throw new Error('B+ Tree order must be an integer >= 3');
      }
      this.order = order;
      this.maxKeys = order - 1;
      this.minLeafKeys = Math.ceil((order - 1) / 2);
      this.minInternalKeys = Math.ceil(order / 2) - 1;
      this.root = new BPlusNode(true);
      this.size = 0;
    }

    search(key) {
      const path = [];
      let curr = this.root;
      while (!curr.isLeaf) {
        path.push(curr.id);
        let idx = 0;
        while (idx < curr.keys.length && key >= curr.keys[idx]) {
          idx += 1;
        }
        curr = curr.children[idx];
      }
      path.push(curr.id);
      const pos = curr.keys.indexOf(key);
      return {
        found: pos !== -1,
        value: pos !== -1 ? curr.values[pos] : undefined,
        leafId: curr.id,
        path,
      };
    }

    rangeQuery(startKey, endKey) {
      const lo = Math.min(startKey, endKey);
      const hi = Math.max(startKey, endKey);
      const path = [];
      let curr = this.root;
      while (!curr.isLeaf) {
        path.push(curr.id);
        let idx = 0;
        while (idx < curr.keys.length && lo >= curr.keys[idx]) {
          idx += 1;
        }
        curr = curr.children[idx];
      }

      const results = [];
      const visitedLeaves = [];
      while (curr) {
        visitedLeaves.push(curr.id);
        path.push(curr.id);
        for (let i = 0; i < curr.keys.length; i += 1) {
          const k = curr.keys[i];
          if (k > hi) {
            return { results, path, visitedLeaves };
          }
          if (k >= lo) {
            results.push({ key: k, value: curr.values[i] });
          }
        }
        curr = curr.next;
      }
      return { results, path, visitedLeaves };
    }

    insert(key, value = `v${key}`) {
      if (typeof key !== 'number' || Number.isNaN(key)) {
        throw new Error('Key must be a valid number');
      }
      const trace = [];
      const split = this._insertRecursive(this.root, key, value, trace);
      if (split) {
        const newRoot = new BPlusNode(false);
        newRoot.keys = [split.promotedKey];
        newRoot.children = [this.root, split.rightNode];
        this.root = newRoot;
        trace.push(`New root ${newRoot.id} created with separator ${split.promotedKey}`);
      }
      return { trace, path: this.search(key).path };
    }

    _insertRecursive(node, key, value, trace) {
      if (node.isLeaf) {
        const existingIdx = node.keys.indexOf(key);
        if (existingIdx !== -1) {
          node.values[existingIdx] = value;
          trace.push(`Updated existing key ${key} in leaf ${node.id}`);
          return null;
        }
        let pos = 0;
        while (pos < node.keys.length && node.keys[pos] < key) {
          pos += 1;
        }
        node.keys.splice(pos, 0, key);
        node.values.splice(pos, 0, value);
        this.size += 1;
        trace.push(`Inserted (${key}: ${value}) into leaf ${node.id}`);

        if (node.keys.length <= this.maxKeys) {
          return null;
        }

        // Split leaf: copy-up middle key to parent
        const mid = Math.ceil(node.keys.length / 2);
        const right = new BPlusNode(true);
        right.keys = node.keys.splice(mid);
        right.values = node.values.splice(mid);
        right.next = node.next;
        node.next = right;

        const promotedKey = right.keys[0];
        trace.push(`Split leaf ${node.id} -> ${right.id}; copy-up key ${promotedKey}`);
        return { promotedKey, rightNode: right };
      }

      let childIdx = 0;
      while (childIdx < node.keys.length && key >= node.keys[childIdx]) {
        childIdx += 1;
      }
      const split = this._insertRecursive(node.children[childIdx], key, value, trace);
      if (!split) return null;

      node.keys.splice(childIdx, 0, split.promotedKey);
      node.children.splice(childIdx + 1, 0, split.rightNode);

      if (node.keys.length <= this.maxKeys) {
        return null;
      }

      // Split internal node: push-up middle key (removed from both children)
      const mid = Math.floor(node.keys.length / 2);
      const promotedKey = node.keys[mid];
      const right = new BPlusNode(false);
      right.keys = node.keys.splice(mid + 1);
      node.keys.pop(); // remove promotedKey from left
      right.children = node.children.splice(mid + 1);

      trace.push(`Split internal ${node.id} -> ${right.id}; push-up key ${promotedKey}`);
      return { promotedKey, rightNode: right };
    }

    delete(key) {
      const trace = [];
      const removed = this._deleteRecursive(this.root, key, trace);
      if (!removed) {
        trace.push(`Key ${key} not found`);
        return { deleted: false, trace };
      }
      this.size -= 1;

      if (!this.root.isLeaf && this.root.keys.length === 0) {
        const oldRoot = this.root;
        this.root = this.root.children[0];
        trace.push(`Collapsed empty root ${oldRoot.id} -> ${this.root.id}`);
      }
      return { deleted: true, trace };
    }

    _deleteRecursive(node, key, trace) {
      if (node.isLeaf) {
        const pos = node.keys.indexOf(key);
        if (pos === -1) return false;
        node.keys.splice(pos, 1);
        node.values.splice(pos, 1);
        trace.push(`Deleted key ${key} from leaf ${node.id}`);
        return true;
      }

      let childIdx = 0;
      while (childIdx < node.keys.length && key >= node.keys[childIdx]) {
        childIdx += 1;
      }
      const child = node.children[childIdx];
      const deleted = this._deleteRecursive(child, key, trace);
      if (!deleted) return false;

      const minKeys = child.isLeaf ? this.minLeafKeys : this.minInternalKeys;
      if (child.keys.length < minKeys) {
        this._rebalanceChild(node, childIdx, trace);
      }
      return true;
    }

    _rebalanceChild(parent, childIdx, trace) {
      const child = parent.children[childIdx];
      const minKeys = child.isLeaf ? this.minLeafKeys : this.minInternalKeys;
      const leftSibling = childIdx > 0 ? parent.children[childIdx - 1] : null;
      const rightSibling = childIdx < parent.children.length - 1 ? parent.children[childIdx + 1] : null;

      // 1. Borrow from left sibling
      if (leftSibling && leftSibling.keys.length > minKeys) {
        if (child.isLeaf) {
          child.keys.unshift(leftSibling.keys.pop());
          child.values.unshift(leftSibling.values.pop());
          parent.keys[childIdx - 1] = child.keys[0];
        } else {
          child.keys.unshift(parent.keys[childIdx - 1]);
          parent.keys[childIdx - 1] = leftSibling.keys.pop();
          child.children.unshift(leftSibling.children.pop());
        }
        trace.push(`Borrowed from left sibling ${leftSibling.id} into ${child.id}`);
        return;
      }

      // 2. Borrow from right sibling
      if (rightSibling && rightSibling.keys.length > minKeys) {
        if (child.isLeaf) {
          child.keys.push(rightSibling.keys.shift());
          child.values.push(rightSibling.values.shift());
          parent.keys[childIdx] = rightSibling.keys[0];
        } else {
          child.keys.push(parent.keys[childIdx]);
          parent.keys[childIdx] = rightSibling.keys.shift();
          child.children.push(rightSibling.children.shift());
        }
        trace.push(`Borrowed from right sibling ${rightSibling.id} into ${child.id}`);
        return;
      }

      // 3. Merge with left sibling
      if (leftSibling) {
        if (child.isLeaf) {
          leftSibling.keys.push(...child.keys);
          leftSibling.values.push(...child.values);
          leftSibling.next = child.next;
        } else {
          leftSibling.keys.push(parent.keys[childIdx - 1], ...child.keys);
          leftSibling.children.push(...child.children);
        }
        parent.keys.splice(childIdx - 1, 1);
        parent.children.splice(childIdx, 1);
        trace.push(`Merged ${child.id} into left sibling ${leftSibling.id}`);
        return;
      }

      // 4. Merge with right sibling
      if (rightSibling) {
        if (child.isLeaf) {
          child.keys.push(...rightSibling.keys);
          child.values.push(...rightSibling.values);
          child.next = rightSibling.next;
        } else {
          child.keys.push(parent.keys[childIdx], ...rightSibling.keys);
          child.children.push(...rightSibling.children);
        }
        parent.keys.splice(childIdx, 1);
        parent.children.splice(childIdx + 1, 1);
        trace.push(`Merged right sibling ${rightSibling.id} into ${child.id}`);
      }
    }

    getStats() {
      let height = 0;
      let nodeCount = 0;
      let leafCount = 0;
      let totalLeafKeys = 0;

      const walk = (node, depth) => {
        nodeCount += 1;
        if (node.isLeaf) {
          leafCount += 1;
          totalLeafKeys += node.keys.length;
          height = Math.max(height, depth);
          return;
        }
        for (const child of node.children) {
          walk(child, depth + 1);
        }
      };

      walk(this.root, 1);
      const capacity = leafCount * this.maxKeys;
      const fillFactor = capacity > 0 ? Math.round((totalLeafKeys / capacity) * 100) : 0;
      return {
        order: this.order,
        size: this.size,
        height,
        nodeCount,
        leafCount,
        fillFactor,
      };
    }

    getLevels() {
      const levels = [];
      let queue = [this.root];
      while (queue.length > 0) {
        levels.push(queue);
        const nextQueue = [];
        for (const n of queue) {
          if (!n.isLeaf) {
            nextQueue.push(...n.children);
          }
        }
        queue = nextQueue;
      }
      return levels;
    }

    getAllEntries() {
      let curr = this.root;
      while (!curr.isLeaf) {
        curr = curr.children[0];
      }
      const entries = [];
      while (curr) {
        for (let i = 0; i < curr.keys.length; i += 1) {
          entries.push({ key: curr.keys[i], value: curr.values[i] });
        }
        curr = curr.next;
      }
      return entries;
    }

    validateInvariants() {
      const violations = [];
      const leafDepths = new Set();

      const check = (node, depth, minBound, maxBound) => {
        // Keys sorted strictly ascending
        for (let i = 1; i < node.keys.length; i += 1) {
          if (node.keys[i] <= node.keys[i - 1]) {
            violations.push(`Node ${node.id} keys not strictly sorted`);
          }
        }
        // Key count bounds
        if (node !== this.root) {
          const minK = node.isLeaf ? this.minLeafKeys : this.minInternalKeys;
          if (node.keys.length < minK) {
            violations.push(`Node ${node.id} underflow (${node.keys.length} < ${minK})`);
          }
        }
        if (node.keys.length > this.maxKeys) {
          violations.push(`Node ${node.id} overflow (${node.keys.length} > ${this.maxKeys})`);
        }
        for (const k of node.keys) {
          if (minBound !== null && k < minBound) {
            violations.push(`Key ${k} in ${node.id} violates lower bound ${minBound}`);
          }
          if (maxBound !== null && k >= maxBound) {
            violations.push(`Key ${k} in ${node.id} violates upper bound ${maxBound}`);
          }
        }

        if (node.isLeaf) {
          leafDepths.add(depth);
          return;
        }
        if (node.children.length !== node.keys.length + 1) {
          violations.push(`Internal node ${node.id} child count mismatch`);
          return;
        }
        for (let i = 0; i < node.children.length; i += 1) {
          const lo = i === 0 ? minBound : node.keys[i - 1];
          const hi = i === node.keys.length ? maxBound : node.keys[i];
          check(node.children[i], depth + 1, lo, hi);
        }
      };

      check(this.root, 1, null, null);
      if (leafDepths.size > 1) {
        violations.push(`Unbalanced leaf depths: ${[...leafDepths].join(', ')}`);
      }

      // Linked-leaf sorted order check
      const entries = this.getAllEntries();
      if (entries.length !== this.size) {
        violations.push(`Leaf chain count ${entries.length} != tree size ${this.size}`);
      }
      for (let i = 1; i < entries.length; i += 1) {
        if (entries[i].key <= entries[i - 1].key) {
          violations.push(`Leaf chain out of order at key ${entries[i].key}`);
        }
      }

      return { ok: violations.length === 0, violations };
    }
  }

  return { BPlusTree, BPlusNode };
});
