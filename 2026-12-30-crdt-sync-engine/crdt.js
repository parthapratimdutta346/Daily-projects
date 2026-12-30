'use strict';

/**
 * Zero-dependency Conflict-Free Replicated Data Types (CRDT)
 * and Delta-State Sync Engine.
 */

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    if (keysA[i] !== keysB[i] || !deepEqual(a[keysA[i]], b[keysB[i]])) {
      return false;
    }
  }
  return true;
}

function stableKey(value) {
  return JSON.stringify(value);
}

/**
 * Grow-Only Counter (state-based + delta-state).
 */
class GCounter {
  constructor(nodeId, counts = {}) {
    this.nodeId = nodeId;
    this.counts = { ...counts };
  }

  increment(amount = 1) {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error(`GCounter increment must be non-negative, got ${amount}`);
    }
    const next = (this.counts[this.nodeId] || 0) + amount;
    this.counts[this.nodeId] = next;
    return new GCounter(this.nodeId, { [this.nodeId]: next });
  }

  value() {
    let sum = 0;
    for (const v of Object.values(this.counts)) {
      sum += v;
    }
    return sum;
  }

  merge(other) {
    for (const [node, val] of Object.entries(other.counts)) {
      if ((this.counts[node] || 0) < val) {
        this.counts[node] = val;
      }
    }
    return this;
  }

  clone(nodeId = this.nodeId) {
    return new GCounter(nodeId, this.counts);
  }

  toJSON() {
    return { type: 'GCounter', counts: { ...this.counts } };
  }

  static fromJSON(nodeId, json) {
    return new GCounter(nodeId, json.counts || {});
  }
}

/**
 * Positive-Negative Counter built from two G-Counters.
 */
class PNCounter {
  constructor(nodeId, pos = null, neg = null) {
    this.nodeId = nodeId;
    this.pos = pos ? pos.clone(nodeId) : new GCounter(nodeId);
    this.neg = neg ? neg.clone(nodeId) : new GCounter(nodeId);
  }

  increment(amount = 1) {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error(`PNCounter increment must be non-negative, got ${amount}`);
    }
    const deltaPos = this.pos.increment(amount);
    return new PNCounter(this.nodeId, deltaPos, new GCounter(this.nodeId));
  }

  decrement(amount = 1) {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error(`PNCounter decrement must be non-negative, got ${amount}`);
    }
    const deltaNeg = this.neg.increment(amount);
    return new PNCounter(this.nodeId, new GCounter(this.nodeId), deltaNeg);
  }

  value() {
    return this.pos.value() - this.neg.value();
  }

  merge(other) {
    this.pos.merge(other.pos);
    this.neg.merge(other.neg);
    return this;
  }

  clone(nodeId = this.nodeId) {
    return new PNCounter(nodeId, this.pos, this.neg);
  }

  toJSON() {
    return {
      type: 'PNCounter',
      pos: this.pos.toJSON(),
      neg: this.neg.toJSON(),
    };
  }

  static fromJSON(nodeId, json) {
    return new PNCounter(
      nodeId,
      GCounter.fromJSON(nodeId, json.pos || {}),
      GCounter.fromJSON(nodeId, json.neg || {})
    );
  }
}

/**
 * Last-Write-Wins Register using (timestamp, nodeId) total order.
 */
class LWWRegister {
  constructor(nodeId, value = undefined, timestamp = 0, writerId = '') {
    this.nodeId = nodeId;
    this.value_ = value;
    this.timestamp = timestamp;
    this.writerId = writerId;
  }

  static _isNewer(tsA, writerA, tsB, writerB) {
    if (tsA !== tsB) return tsA > tsB;
    return writerA > writerB;
  }

  set(value, timestamp = null) {
    const ts = timestamp !== null ? timestamp : this.timestamp + 1;
    if (LWWRegister._isNewer(ts, this.nodeId, this.timestamp, this.writerId)) {
      this.value_ = value;
      this.timestamp = ts;
      this.writerId = this.nodeId;
    }
    return new LWWRegister(this.nodeId, this.value_, this.timestamp, this.writerId);
  }

  value() {
    return this.value_;
  }

  merge(other) {
    if (LWWRegister._isNewer(other.timestamp, other.writerId, this.timestamp, this.writerId)) {
      this.value_ = other.value_;
      this.timestamp = other.timestamp;
      this.writerId = other.writerId;
    }
    return this;
  }

  clone(nodeId = this.nodeId) {
    return new LWWRegister(nodeId, this.value_, this.timestamp, this.writerId);
  }

  toJSON() {
    return {
      type: 'LWWRegister',
      value: this.value_,
      timestamp: this.timestamp,
      writerId: this.writerId,
    };
  }

  static fromJSON(nodeId, json) {
    return new LWWRegister(nodeId, json.value, json.timestamp || 0, json.writerId || '');
  }
}

/**
 * Observed-Remove Set (Add-Wins semantics) with delta-state support.
 * Tracks added tags (element -> Set<tag>) and tombstoned tags (Set<tag>).
 */
class ORSet {
  constructor(nodeId) {
    this.nodeId = nodeId;
    this.seq = 0;
    this.adds = new Map(); // serializedElement -> { raw, tags: Set<string> }
    this.tombstones = new Set();
  }

  _nextTag() {
    this.seq += 1;
    return `${this.nodeId}:${this.seq}`;
  }

  _ensureEntry(key, raw) {
    let entry = this.adds.get(key);
    if (!entry) {
      entry = { raw, tags: new Set() };
      this.adds.set(key, entry);
    }
    return entry;
  }

  add(element) {
    const key = stableKey(element);
    const tag = this._nextTag();
    const entry = this._ensureEntry(key, element);
    entry.tags.add(tag);

    const delta = new ORSet(this.nodeId);
    delta._ensureEntry(key, element).tags.add(tag);
    return delta;
  }

  remove(element) {
    const key = stableKey(element);
    const entry = this.adds.get(key);
    const delta = new ORSet(this.nodeId);
    if (!entry) return delta;

    for (const tag of entry.tags) {
      if (!this.tombstones.has(tag)) {
        this.tombstones.add(tag);
        delta.tombstones.add(tag);
      }
    }
    return delta;
  }

  has(element) {
    const entry = this.adds.get(stableKey(element));
    if (!entry) return false;
    for (const tag of entry.tags) {
      if (!this.tombstones.has(tag)) return true;
    }
    return false;
  }

  values() {
    const out = [];
    for (const entry of this.adds.values()) {
      for (const tag of entry.tags) {
        if (!this.tombstones.has(tag)) {
          out.push(entry.raw);
          break;
        }
      }
    }
    return out.sort((a, b) => stableKey(a).localeCompare(stableKey(b)));
  }

  merge(other) {
    for (const tag of other.tombstones) {
      this.tombstones.add(tag);
    }
    for (const [key, entry] of other.adds.entries()) {
      const target = this._ensureEntry(key, entry.raw);
      for (const tag of entry.tags) {
        target.tags.add(tag);
      }
    }
    return this;
  }

  clone(nodeId = this.nodeId) {
    const copy = new ORSet(nodeId);
    copy.seq = this.seq;
    for (const tag of this.tombstones) {
      copy.tombstones.add(tag);
    }
    for (const [key, entry] of this.adds.entries()) {
      const target = copy._ensureEntry(key, entry.raw);
      for (const tag of entry.tags) {
        target.tags.add(tag);
      }
    }
    return copy;
  }

  toJSON() {
    const addsObj = {};
    for (const [key, entry] of this.adds.entries()) {
      addsObj[key] = {
        raw: entry.raw,
        tags: [...entry.tags].sort(),
      };
    }
    return {
      type: 'ORSet',
      adds: addsObj,
      tombstones: [...this.tombstones].sort(),
    };
  }
}

/**
 * Last-Write-Wins Element Map (supports set/delete per key with tombstones).
 */
class LWWMap {
  constructor(nodeId) {
    this.nodeId = nodeId;
    this.clock = 0;
    this.entries = new Map(); // key -> { deleted, value, timestamp, writerId }
  }

  _tick(timestamp = null) {
    const ts = timestamp !== null ? timestamp : this.clock + 1;
    if (ts > this.clock) this.clock = ts;
    return ts;
  }

  set(key, value, timestamp = null) {
    const ts = this._tick(timestamp);
    const candidate = { deleted: false, value, timestamp: ts, writerId: this.nodeId };
    this._applyEntry(key, candidate);

    const delta = new LWWMap(this.nodeId);
    delta.entries.set(key, { ...candidate });
    return delta;
  }

  delete(key, timestamp = null) {
    const ts = this._tick(timestamp);
    const candidate = { deleted: true, value: undefined, timestamp: ts, writerId: this.nodeId };
    this._applyEntry(key, candidate);

    const delta = new LWWMap(this.nodeId);
    delta.entries.set(key, { ...candidate });
    return delta;
  }

  _applyEntry(key, candidate) {
    const cur = this.entries.get(key);
    if (
      !cur ||
      LWWRegister._isNewer(candidate.timestamp, candidate.writerId, cur.timestamp, cur.writerId)
    ) {
      this.entries.set(key, { ...candidate });
      if (candidate.timestamp > this.clock) {
        this.clock = candidate.timestamp;
      }
    }
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry || entry.deleted) return undefined;
    return entry.value;
  }

  has(key) {
    const entry = this.entries.get(key);
    return Boolean(entry && !entry.deleted);
  }

  toObject() {
    const obj = {};
    for (const key of [...this.entries.keys()].sort()) {
      const entry = this.entries.get(key);
      if (!entry.deleted) {
        obj[key] = entry.value;
      }
    }
    return obj;
  }

  merge(other) {
    for (const [key, entry] of other.entries.entries()) {
      this._applyEntry(key, entry);
    }
    return this;
  }

  clone(nodeId = this.nodeId) {
    const copy = new LWWMap(nodeId);
    copy.clock = this.clock;
    for (const [key, entry] of this.entries.entries()) {
      copy.entries.set(key, { ...entry });
    }
    return copy;
  }

  toJSON() {
    const entries = {};
    for (const key of [...this.entries.keys()].sort()) {
      entries[key] = { ...this.entries.get(key) };
    }
    return { type: 'LWWMap', entries };
  }
}

/**
 * Multi-CRDT Replica & Network Partition Simulator.
 */
class ReplicaNode {
  constructor(nodeId) {
    this.nodeId = nodeId;
    this.registers = new Map();
    this.counters = new Map();
    this.sets = new Map();
    this.maps = new Map();
    this.pendingDeltas = [];
  }

  _getOrCreate(store, name, Ctor) {
    let inst = store.get(name);
    if (!inst) {
      inst = new Ctor(this.nodeId);
      store.set(name, inst);
    }
    return inst;
  }

  setRegister(name, value, timestamp = null) {
    const reg = this._getOrCreate(this.registers, name, LWWRegister);
    const delta = reg.set(value, timestamp);
    this.pendingDeltas.push({ kind: 'register', name, delta });
    return reg.value();
  }

  incrementCounter(name, amount = 1) {
    const ctr = this._getOrCreate(this.counters, name, PNCounter);
    const delta = ctr.increment(amount);
    this.pendingDeltas.push({ kind: 'counter', name, delta });
    return ctr.value();
  }

  decrementCounter(name, amount = 1) {
    const ctr = this._getOrCreate(this.counters, name, PNCounter);
    const delta = ctr.decrement(amount);
    this.pendingDeltas.push({ kind: 'counter', name, delta });
    return ctr.value();
  }

  addToSet(name, element) {
    const set = this._getOrCreate(this.sets, name, ORSet);
    const delta = set.add(element);
    this.pendingDeltas.push({ kind: 'set', name, delta });
    return set.values();
  }

  removeFromSet(name, element) {
    const set = this._getOrCreate(this.sets, name, ORSet);
    const delta = set.remove(element);
    this.pendingDeltas.push({ kind: 'set', name, delta });
    return set.values();
  }

  setMapKey(name, key, value, timestamp = null) {
    const map = this._getOrCreate(this.maps, name, LWWMap);
    const delta = map.set(key, value, timestamp);
    this.pendingDeltas.push({ kind: 'map', name, delta });
    return map.toObject();
  }

  deleteMapKey(name, key, timestamp = null) {
    const map = this._getOrCreate(this.maps, name, LWWMap);
    const delta = map.delete(key, timestamp);
    this.pendingDeltas.push({ kind: 'map', name, delta });
    return map.toObject();
  }

  applyDeltaPacket(packet) {
    if (packet.kind === 'register') {
      this._getOrCreate(this.registers, packet.name, LWWRegister).merge(packet.delta);
    } else if (packet.kind === 'counter') {
      this._getOrCreate(this.counters, packet.name, PNCounter).merge(packet.delta);
    } else if (packet.kind === 'set') {
      this._getOrCreate(this.sets, packet.name, ORSet).merge(packet.delta);
    } else if (packet.kind === 'map') {
      this._getOrCreate(this.maps, packet.name, LWWMap).merge(packet.delta);
    } else {
      throw new Error(`Unknown delta packet kind: ${packet.kind}`);
    }
  }

  mergeFullState(other) {
    for (const [name, reg] of other.registers.entries()) {
      this._getOrCreate(this.registers, name, LWWRegister).merge(reg);
    }
    for (const [name, ctr] of other.counters.entries()) {
      this._getOrCreate(this.counters, name, PNCounter).merge(ctr);
    }
    for (const [name, set] of other.sets.entries()) {
      this._getOrCreate(this.sets, name, ORSet).merge(set);
    }
    for (const [name, map] of other.maps.entries()) {
      this._getOrCreate(this.maps, name, LWWMap).merge(map);
    }
    return this;
  }

  snapshot() {
    const out = { registers: {}, counters: {}, sets: {}, maps: {} };
    for (const name of [...this.registers.keys()].sort()) {
      out.registers[name] = this.registers.get(name).value();
    }
    for (const name of [...this.counters.keys()].sort()) {
      out.counters[name] = this.counters.get(name).value();
    }
    for (const name of [...this.sets.keys()].sort()) {
      out.sets[name] = this.sets.get(name).values();
    }
    for (const name of [...this.maps.keys()].sort()) {
      out.maps[name] = this.maps.get(name).toObject();
    }
    return out;
  }
}

class SyncCluster {
  constructor(nodeIds) {
    this.nodes = new Map();
    for (const id of nodeIds) {
      this.nodes.set(id, new ReplicaNode(id));
    }
    this.blockedPairs = new Set();
    this.syncLog = [];
  }

  node(id) {
    const n = this.nodes.get(id);
    if (!n) throw new Error(`Unknown node: ${id}`);
    return n;
  }

  _pairKey(a, b) {
    return a < b ? `${a}<->${b}` : `${b}<->${a}`;
  }

  partition(a, b) {
    this.blockedPairs.add(this._pairKey(a, b));
  }

  isolate(id) {
    for (const other of this.nodes.keys()) {
      if (other !== id) this.partition(id, other);
    }
  }

  healAll() {
    this.blockedPairs.clear();
  }

  canCommunicate(a, b) {
    return !this.blockedPairs.has(this._pairKey(a, b));
  }

  syncPair(fromId, toId) {
    if (!this.canCommunicate(fromId, toId)) {
      return { synced: false, reason: 'partitioned', deltasApplied: 0 };
    }
    const fromNode = this.node(fromId);
    const toNode = this.node(toId);
    let applied = 0;
    for (const pkt of fromNode.pendingDeltas) {
      toNode.applyDeltaPacket(pkt);
      applied += 1;
    }
    // Also ensure full anti-entropy convergence for previously received deltas.
    toNode.mergeFullState(fromNode);
    this.syncLog.push({ from: fromId, to: toId, deltasApplied: applied });
    return { synced: true, deltasApplied: applied };
  }

  gossipRound() {
    const ids = [...this.nodes.keys()];
    let rounds = 0;
    for (const a of ids) {
      for (const b of ids) {
        if (a !== b && this.canCommunicate(a, b)) {
          this.syncPair(a, b);
          rounds += 1;
        }
      }
    }
    for (const n of this.nodes.values()) {
      if (this.blockedPairs.size === 0) {
        n.pendingDeltas = [];
      }
    }
    return rounds;
  }

  hasConverged() {
    const snapshots = [...this.nodes.values()].map((n) => n.snapshot());
    for (let i = 1; i < snapshots.length; i += 1) {
      if (!deepEqual(snapshots[0], snapshots[i])) {
        return false;
      }
    }
    return true;
  }
}

/**
 * Verify CRDT semilattice laws (commutativity, associativity, idempotency)
 * on three replica states A, B, C.
 */
function verifySemilatticeLaws(a, b, c) {
  const mergeAll = (x, y) => x.clone(x.nodeId).merge(y);

  const ab = mergeAll(a, b);
  const ba = mergeAll(b, a);
  const commutative = deepEqual(ab.toJSON ? ab.toJSON() : ab.toObject(), ba.toJSON ? ba.toJSON() : ba.toObject());

  const ab_c = mergeAll(ab, c);
  const bc = mergeAll(b, c);
  const a_bc = mergeAll(a, bc);
  const associative = deepEqual(
    ab_c.toJSON ? ab_c.toJSON() : ab_c.toObject(),
    a_bc.toJSON ? a_bc.toJSON() : a_bc.toObject()
  );

  const aa = mergeAll(a, a);
  const idempotent = deepEqual(
    aa.toJSON ? aa.toJSON() : aa.toObject(),
    a.toJSON ? a.toJSON() : a.toObject()
  );

  return {
    commutative,
    associative,
    idempotent,
    allPassed: commutative && associative && idempotent,
  };
}

module.exports = {
  GCounter,
  PNCounter,
  LWWRegister,
  ORSet,
  LWWMap,
  ReplicaNode,
  SyncCluster,
  verifySemilatticeLaws,
  deepEqual,
};
