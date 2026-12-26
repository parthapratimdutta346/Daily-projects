'use strict';

/**
 * Deterministic seeded PRNG (Mulberry32).
 * Ensures simulations and election timers are reproducible given the same seed.
 */
function createRng(seed = 1) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const Role = Object.freeze({
  FOLLOWER: 'FOLLOWER',
  CANDIDATE: 'CANDIDATE',
  LEADER: 'LEADER',
});

/**
 * Applies a simple KV command string to a state machine map.
 * Supported: "SET key value", "DEL key", "NOOP"
 */
function applyCommand(stateMachine, command) {
  if (!command || command === 'NOOP') {
    return null;
  }
  const parts = String(command).trim().split(/\s+/);
  const op = parts[0]?.toUpperCase();
  if (op === 'SET' && parts.length >= 3) {
    const key = parts[1];
    const value = parts.slice(2).join(' ');
    stateMachine[key] = value;
    return value;
  }
  if (op === 'DEL' && parts.length >= 2) {
    const key = parts[1];
    const existed = Object.prototype.hasOwnProperty.call(stateMachine, key);
    delete stateMachine[key];
    return existed;
  }
  stateMachine.__lastRaw = command;
  return command;
}

class RaftNode {
  constructor(id, peerIds, options = {}) {
    this.id = id;
    this.peerIds = [...peerIds];
    this.clusterSize = this.peerIds.length + 1;
    this.rng = options.rng || createRng(id.charCodeAt(0) + 17);
    this.electionTimeoutRange = options.electionTimeoutRange || [10, 20];
    this.heartbeatInterval = options.heartbeatInterval || 3;

    // Persistent state (in Raft paper)
    this.currentTerm = 0;
    this.votedFor = null;
    // 1-indexed logically; index 0 is a sentinel entry { term: 0, command: null, index: 0 }
    this.log = [{ term: 0, command: null, index: 0 }];

    // Volatile state
    this.role = Role.FOLLOWER;
    this.alive = true;
    this.commitIndex = 0;
    this.lastApplied = 0;
    this.stateMachine = {};
    this.knownLeaderId = null;

    // Leader-only volatile state
    this.nextIndex = new Map();
    this.matchIndex = new Map();

    // Candidate-only state
    this.votesGranted = new Set();

    // Timers (tick-based)
    this.ticksSinceHeartbeat = 0;
    this.electionTimeout = this._randomElectionTimeout();
    this.heartbeatCountdown = 0;
  }

  _randomElectionTimeout() {
    const [min, max] = this.electionTimeoutRange;
    return min + Math.floor(this.rng() * (max - min + 1));
  }

  lastLogIndex() {
    return this.log.length - 1;
  }

  lastLogTerm() {
    return this.log[this.log.length - 1].term;
  }

  _becomeFollower(term, leaderId = null) {
    if (term > this.currentTerm) {
      this.currentTerm = term;
      this.votedFor = null;
    }
    this.role = Role.FOLLOWER;
    this.votesGranted.clear();
    if (leaderId !== null) {
      this.knownLeaderId = leaderId;
    }
    this.ticksSinceHeartbeat = 0;
    this.electionTimeout = this._randomElectionTimeout();
  }

  _startElection(emit) {
    this.currentTerm += 1;
    this.role = Role.CANDIDATE;
    this.votedFor = this.id;
    this.knownLeaderId = null;
    this.votesGranted = new Set([this.id]);
    this.ticksSinceHeartbeat = 0;
    this.electionTimeout = this._randomElectionTimeout();

    emit('election_start', {
      nodeId: this.id,
      term: this.currentTerm,
      lastLogIndex: this.lastLogIndex(),
      lastLogTerm: this.lastLogTerm(),
    });

    const outbound = [];
    for (const peerId of this.peerIds) {
      outbound.push({
        type: 'RequestVote',
        from: this.id,
        to: peerId,
        term: this.currentTerm,
        candidateId: this.id,
        lastLogIndex: this.lastLogIndex(),
        lastLogTerm: this.lastLogTerm(),
      });
    }

    // Single-node cluster edge case
    if (this.votesGranted.size > this.clusterSize / 2) {
      outbound.push(...this._becomeLeader(emit));
    }
    return outbound;
  }

  _becomeLeader(emit) {
    this.role = Role.LEADER;
    this.knownLeaderId = this.id;
    this.heartbeatCountdown = 0;
    const nextIdx = this.lastLogIndex() + 1;
    this.nextIndex.clear();
    this.matchIndex.clear();
    for (const peerId of this.peerIds) {
      this.nextIndex.set(peerId, nextIdx);
      this.matchIndex.set(peerId, 0);
    }

    emit('leader_elected', {
      nodeId: this.id,
      term: this.currentTerm,
      lastLogIndex: this.lastLogIndex(),
    });

    return this._broadcastAppendEntries();
  }

  _broadcastAppendEntries() {
    this.heartbeatCountdown = this.heartbeatInterval;
    const messages = [];
    for (const peerId of this.peerIds) {
      const nextIdx = this.nextIndex.get(peerId) ?? 1;
      const prevLogIndex = Math.max(0, nextIdx - 1);
      const prevLogTerm = this.log[prevLogIndex]?.term ?? 0;
      const entries = this.log.slice(nextIdx).map((e) => ({ ...e }));

      messages.push({
        type: 'AppendEntries',
        from: this.id,
        to: peerId,
        term: this.currentTerm,
        leaderId: this.id,
        prevLogIndex,
        prevLogTerm,
        entries,
        leaderCommit: this.commitIndex,
      });
    }
    return messages;
  }

  _advanceCommitIndex(emit) {
    if (this.role !== Role.LEADER) return;

    const lastIdx = this.lastLogIndex();
    for (let n = lastIdx; n > this.commitIndex; n -= 1) {
      // Raft Section 5.4.2: Leader only commits entries from its own current term by counting replicas.
      if (this.log[n].term !== this.currentTerm) {
        continue;
      }
      let replicas = 1; // self
      for (const peerId of this.peerIds) {
        if ((this.matchIndex.get(peerId) ?? 0) >= n) {
          replicas += 1;
        }
      }
      if (replicas > this.clusterSize / 2) {
        this.commitIndex = n;
        emit('commit_advanced', {
          leaderId: this.id,
          term: this.currentTerm,
          commitIndex: this.commitIndex,
        });
        this._applyCommitted(emit);
        break;
      }
    }
  }

  _applyCommitted(emit) {
    while (this.lastApplied < this.commitIndex) {
      this.lastApplied += 1;
      const entry = this.log[this.lastApplied];
      const result = applyCommand(this.stateMachine, entry.command);
      emit('entry_applied', {
        nodeId: this.id,
        index: entry.index,
        term: entry.term,
        command: entry.command,
        result,
      });
    }
  }

  tick(emit) {
    if (!this.alive) return [];

    if (this.role === Role.LEADER) {
      this.heartbeatCountdown -= 1;
      if (this.heartbeatCountdown <= 0) {
        return this._broadcastAppendEntries();
      }
      return [];
    }

    this.ticksSinceHeartbeat += 1;
    if (this.ticksSinceHeartbeat >= this.electionTimeout) {
      return this._startElection(emit);
    }
    return [];
  }

  handleMessage(msg, emit) {
    if (!this.alive) return [];

    if (msg.type === 'RequestVote') {
      return [this._handleRequestVote(msg, emit)];
    }
    if (msg.type === 'RequestVoteResponse') {
      return this._handleRequestVoteResponse(msg, emit);
    }
    if (msg.type === 'AppendEntries') {
      return [this._handleAppendEntries(msg, emit)];
    }
    if (msg.type === 'AppendEntriesResponse') {
      this._handleAppendEntriesResponse(msg, emit);
      return [];
    }
    return [];
  }

  _isCandidateLogUpToDate(candidateLastTerm, candidateLastIndex) {
    const myTerm = this.lastLogTerm();
    if (candidateLastTerm !== myTerm) {
      return candidateLastTerm > myTerm;
    }
    return candidateLastIndex >= this.lastLogIndex();
  }

  _handleRequestVote(msg, emit) {
    if (msg.term > this.currentTerm) {
      this._becomeFollower(msg.term, null);
    }

    let voteGranted = false;
    if (msg.term === this.currentTerm) {
      const canVote = this.votedFor === null || this.votedFor === msg.candidateId;
      const upToDate = this._isCandidateLogUpToDate(msg.lastLogTerm, msg.lastLogIndex);
      if (canVote && upToDate) {
        this.votedFor = msg.candidateId;
        this.ticksSinceHeartbeat = 0;
        voteGranted = true;
        emit('vote_granted', {
          voterId: this.id,
          candidateId: msg.candidateId,
          term: this.currentTerm,
        });
      }
    }

    return {
      type: 'RequestVoteResponse',
      from: this.id,
      to: msg.from,
      term: this.currentTerm,
      voteGranted,
    };
  }

  _handleRequestVoteResponse(msg, emit) {
    if (msg.term > this.currentTerm) {
      this._becomeFollower(msg.term, null);
      return [];
    }
    if (this.role !== Role.CANDIDATE || msg.term !== this.currentTerm) {
      return [];
    }
    if (msg.voteGranted) {
      this.votesGranted.add(msg.from);
      if (this.votesGranted.size > this.clusterSize / 2) {
        return this._becomeLeader(emit);
      }
    }
    return [];
  }

  _handleAppendEntries(msg, emit) {
    if (msg.term > this.currentTerm) {
      this._becomeFollower(msg.term, msg.leaderId);
    }

    if (msg.term < this.currentTerm) {
      return {
        type: 'AppendEntriesResponse',
        from: this.id,
        to: msg.from,
        term: this.currentTerm,
        success: false,
        matchIndex: 0,
      };
    }

    // Valid leader for currentTerm
    if (this.role !== Role.FOLLOWER) {
      this._becomeFollower(msg.term, msg.leaderId);
    } else {
      this.knownLeaderId = msg.leaderId;
      this.ticksSinceHeartbeat = 0;
    }

    // Log matching check
    const prevEntry = this.log[msg.prevLogIndex];
    if (!prevEntry || prevEntry.term !== msg.prevLogTerm) {
      return {
        type: 'AppendEntriesResponse',
        from: this.id,
        to: msg.from,
        term: this.currentTerm,
        success: false,
        matchIndex: Math.min(this.lastLogIndex(), msg.prevLogIndex - 1),
      };
    }

    // Append new entries, truncating any conflicting suffix
    let insertAt = msg.prevLogIndex + 1;
    for (const entry of msg.entries) {
      const existing = this.log[insertAt];
      if (existing && existing.term !== entry.term) {
        this.log.splice(insertAt);
      }
      if (!this.log[insertAt]) {
        this.log.push({ term: entry.term, command: entry.command, index: insertAt });
      }
      insertAt += 1;
    }

    if (msg.leaderCommit > this.commitIndex) {
      this.commitIndex = Math.min(msg.leaderCommit, this.lastLogIndex());
      this._applyCommitted(emit);
    }

    return {
      type: 'AppendEntriesResponse',
      from: this.id,
      to: msg.from,
      term: this.currentTerm,
      success: true,
      matchIndex: this.lastLogIndex(),
    };
  }

  _handleAppendEntriesResponse(msg, emit) {
    if (msg.term > this.currentTerm) {
      this._becomeFollower(msg.term, null);
      return;
    }
    if (this.role !== Role.LEADER || msg.term !== this.currentTerm) {
      return;
    }

    if (msg.success) {
      const prevMatch = this.matchIndex.get(msg.from) ?? 0;
      const newMatch = Math.max(prevMatch, msg.matchIndex);
      this.matchIndex.set(msg.from, newMatch);
      this.nextIndex.set(msg.from, newMatch + 1);
      this._advanceCommitIndex(emit);
    } else {
      const currNext = this.nextIndex.get(msg.from) ?? 1;
      const hinted = msg.matchIndex >= 0 ? Math.min(currNext - 1, msg.matchIndex + 1) : currNext - 1;
      this.nextIndex.set(msg.from, Math.max(1, hinted));
    }
  }

  appendClientCommand(command, emit) {
    if (!this.alive || this.role !== Role.LEADER) {
      return { ok: false, error: 'not_leader', leaderId: this.knownLeaderId };
    }
    const index = this.lastLogIndex() + 1;
    const entry = { term: this.currentTerm, command, index };
    this.log.push(entry);
    emit('client_append', {
      leaderId: this.id,
      term: this.currentTerm,
      index,
      command,
    });
    const messages = this._broadcastAppendEntries();
    return { ok: true, index, term: this.currentTerm, messages };
  }

  crash(emit) {
    if (!this.alive) return;
    this.alive = false;
    this.role = Role.FOLLOWER;
    this.votesGranted.clear();
    emit('node_crashed', { nodeId: this.id, term: this.currentTerm });
  }

  revive(emit) {
    if (this.alive) return;
    this.alive = true;
    this.role = Role.FOLLOWER;
    this.ticksSinceHeartbeat = 0;
    this.electionTimeout = this._randomElectionTimeout();
    emit('node_revived', { nodeId: this.id, term: this.currentTerm });
  }
}

class RaftCluster {
  constructor(options = {}) {
    const nodeCount = options.nodeCount ?? 5;
    if (nodeCount < 1) {
      throw new Error('nodeCount must be >= 1');
    }
    this.seed = options.seed ?? 42;
    this.rng = createRng(this.seed);
    this.networkLatency = options.networkLatency ?? 1;
    this.dropRate = options.dropRate ?? 0;
    this.tickCount = 0;

    this.nodeIds = Array.from({ length: nodeCount }, (_, i) => `n${i + 1}`);
    this.nodes = new Map();
    for (const id of this.nodeIds) {
      const peerIds = this.nodeIds.filter((p) => p !== id);
      const nodeSeed = Math.floor(this.rng() * 1e9) ^ id.charCodeAt(1);
      this.nodes.set(
        id,
        new RaftNode(id, peerIds, {
          rng: createRng(nodeSeed),
          electionTimeoutRange: options.electionTimeoutRange || [10, 20],
          heartbeatInterval: options.heartbeatInterval || 3,
        })
      );
    }

    // In-flight RPC queue: { deliverAt, payload }
    this.inFlight = [];
    // Set of blocked directed edges "from->to"
    this.blockedEdges = new Set();
    // Trace of notable cluster events
    this.events = [];
    // Track leaders observed per term for election-safety verification
    this.leadersByTerm = new Map();
  }

  _emit = (type, detail) => {
    const event = { tick: this.tickCount, type, ...detail };
    this.events.push(event);
    if (type === 'leader_elected') {
      if (!this.leadersByTerm.has(detail.term)) {
        this.leadersByTerm.set(detail.term, new Set());
      }
      this.leadersByTerm.get(detail.term).add(detail.nodeId);
    }
  };

  _enqueue(messages) {
    for (const msg of messages) {
      const edge = `${msg.from}->${msg.to}`;
      if (this.blockedEdges.has(edge)) {
        continue;
      }
      if (this.dropRate > 0 && this.rng() < this.dropRate) {
        continue;
      }
      this.inFlight.push({
        deliverAt: this.tickCount + this.networkLatency,
        payload: msg,
      });
    }
  }

  partition(groupA, groupB) {
    this.heal();
    const setA = new Set(groupA);
    const setB = new Set(groupB);
    for (const a of setA) {
      for (const b of setB) {
        this.blockedEdges.add(`${a}->${b}`);
        this.blockedEdges.add(`${b}->${a}`);
      }
    }
    this._emit('partition_created', { groupA: [...setA], groupB: [...setB] });
  }

  heal() {
    if (this.blockedEdges.size > 0) {
      this.blockedEdges.clear();
      this._emit('partition_healed', {});
    }
  }

  killNode(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) throw new Error(`Unknown node: ${nodeId}`);
    node.crash(this._emit);
  }

  reviveNode(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) throw new Error(`Unknown node: ${nodeId}`);
    node.revive(this._emit);
  }

  getLeaders() {
    return [...this.nodes.values()].filter((n) => n.alive && n.role === Role.LEADER);
  }

  getLeader(preferredGroup = null) {
    const leaders = this.getLeaders();
    if (preferredGroup) {
      const allowed = new Set(preferredGroup);
      const matching = leaders.filter((l) => allowed.has(l.id));
      if (matching.length === 0) return null;
      return matching.sort((a, b) => b.currentTerm - a.currentTerm)[0];
    }
    if (leaders.length === 0) return null;
    return leaders.sort((a, b) => b.currentTerm - a.currentTerm)[0];
  }

  submitCommand(command, targetNodeId = null) {
    const target = targetNodeId ? this.nodes.get(targetNodeId) : this.getLeader();
    if (!target) {
      return { ok: false, error: 'no_leader' };
    }
    const res = target.appendClientCommand(command, this._emit);
    if (res.ok && res.messages) {
      this._enqueue(res.messages);
    }
    return {
      ok: res.ok,
      leaderId: target.id,
      index: res.index,
      term: res.term,
      error: res.error,
    };
  }

  step() {
    this.tickCount += 1;

    // 1. Deliver RPCs due at this tick
    const ready = [];
    const remaining = [];
    for (const item of this.inFlight) {
      if (item.deliverAt <= this.tickCount) {
        ready.push(item.payload);
      } else {
        remaining.push(item);
      }
    }
    this.inFlight = remaining;

    for (const msg of ready) {
      const recipient = this.nodes.get(msg.to);
      if (!recipient) continue;
      const replies = recipient.handleMessage(msg, this._emit);
      this._enqueue(replies);
    }

    // 2. Advance node clocks
    for (const node of this.nodes.values()) {
      const outbound = node.tick(this._emit);
      this._enqueue(outbound);
    }
  }

  runTicks(count) {
    for (let i = 0; i < count; i += 1) {
      this.step();
    }
  }

  waitForLeader(maxTicks = 120, preferredGroup = null) {
    for (let i = 0; i < maxTicks; i += 1) {
      const leader = this.getLeader(preferredGroup);
      if (leader) return leader;
      this.step();
    }
    return null;
  }

  verifyInvariants() {
    const violations = [];

    // 1. Election Safety: at most one leader elected per term
    for (const [term, leaders] of this.leadersByTerm.entries()) {
      if (leaders.size > 1) {
        violations.push(`Term ${term} elected multiple leaders: ${[...leaders].join(', ')}`);
      }
    }

    // 2. State Machine Safety: any two nodes that committed index i must have identical (term, command)
    const nodes = [...this.nodes.values()];
    const maxCommit = Math.max(...nodes.map((n) => n.commitIndex));
    for (let idx = 1; idx <= maxCommit; idx += 1) {
      let ref = null;
      let refNode = null;
      for (const node of nodes) {
        if (node.commitIndex >= idx) {
          const entry = node.log[idx];
          if (!ref) {
            ref = entry;
            refNode = node.id;
          } else if (entry.term !== ref.term || entry.command !== ref.command) {
            violations.push(
              `Committed log mismatch at index ${idx}: ${refNode}=(${ref.term},${ref.command}) vs ${node.id}=(${entry.term},${entry.command})`
            );
          }
        }
      }
    }

    return {
      ok: violations.length === 0,
      violations,
    };
  }

  snapshot() {
    return {
      tick: this.tickCount,
      nodes: [...this.nodes.values()].map((n) => ({
        id: n.id,
        alive: n.alive,
        role: n.role,
        term: n.currentTerm,
        votedFor: n.votedFor,
        logLength: n.lastLogIndex(),
        commitIndex: n.commitIndex,
        lastApplied: n.lastApplied,
        stateMachine: { ...n.stateMachine },
      })),
      inFlightCount: this.inFlight.length,
      partitioned: this.blockedEdges.size > 0,
    };
  }
}

module.exports = {
  Role,
  RaftNode,
  RaftCluster,
  createRng,
  applyCommand,
};
