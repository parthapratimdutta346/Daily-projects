(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.FleetEngine = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const COST_PER_1K_TOKENS = {
    planner: 0.008,
    coder: 0.012,
    reviewer: 0.006,
    tester: 0.003,
    researcher: 0.004,
  };

  function createDefaultAgents() {
    return [
      { id: "orca-1", name: "Orca-Planner", role: "planner", color: "#38bdf8" },
      { id: "orca-2", name: "Orca-Coder-A", role: "coder", color: "#a78bfa" },
      { id: "orca-3", name: "Orca-Coder-B", role: "coder", color: "#818cf8" },
      { id: "orca-4", name: "Orca-Reviewer", role: "reviewer", color: "#34d399" },
      { id: "orca-5", name: "Orca-Tester", role: "tester", color: "#fbbf24" },
    ];
  }

  function createDefaultTasks() {
    return [
      { id: "T-101", title: "Analyze repo & map architecture", role: "planner", duration: 4, tokensPerTick: 420, priority: 1, deps: [] },
      { id: "T-102", title: "Draft API contract & types", role: "planner", duration: 3, tokensPerTick: 350, priority: 1, deps: ["T-101"] },
      { id: "T-103", title: "Implement core scheduler loop", role: "coder", duration: 6, tokensPerTick: 680, priority: 1, deps: ["T-102"] },
      { id: "T-104", title: "Implement retry & backoff policy", role: "coder", duration: 5, tokensPerTick: 540, priority: 2, deps: ["T-102"] },
      { id: "T-105", title: "Review scheduler PR diff", role: "reviewer", duration: 4, tokensPerTick: 390, priority: 1, deps: ["T-103"] },
      { id: "T-106", title: "Run unit & fault-injection suite", role: "tester", duration: 5, tokensPerTick: 280, priority: 1, deps: ["T-103", "T-104"] },
      { id: "T-107", title: "Review retry edge cases", role: "reviewer", duration: 3, tokensPerTick: 310, priority: 2, deps: ["T-104"] },
      { id: "T-108", title: "Verify regression benchmarks", role: "tester", duration: 4, tokensPerTick: 260, priority: 2, deps: ["T-105", "T-106", "T-107"] },
    ];
  }

  function createFleet(options = {}) {
    const maxRetries = options.maxRetries ?? 2;
    const rawAgents = options.agents ?? createDefaultAgents();
    const rawTasks = options.tasks ?? createDefaultTasks();

    const state = {
      tick: 0,
      maxRetries,
      nextTaskSeq: rawTasks.length + 101,
      agents: rawAgents.map((a) => ({
        ...a,
        status: "idle", // idle | running | paused | failed
        currentTaskId: null,
        totalTokens: 0,
        totalCost: 0,
        completedCount: 0,
        failedCount: 0,
        pendingFault: false,
      })),
      tasks: rawTasks.map((t) => ({
        ...t,
        status: "queued", // queued | running | completed | failed
        assignedAgentId: null,
        progress: 0,
        retries: 0,
        tokensUsed: 0,
        startedAt: null,
        finishedAt: null,
        deps: Array.isArray(t.deps) ? [...t.deps] : [],
      })),
      segments: [], // { agentId, taskId, title, startTick, endTick, status }
      events: [],   // { tick, level, message }
    };

    logEvent("info", `Fleet initialized with ${state.agents.length} agents and ${state.tasks.length} queued tasks.`);

    function logEvent(level, message) {
      state.events.unshift({ tick: state.tick, level, message });
      if (state.events.length > 60) {
        state.events.pop();
      }
    }

    function getAgent(id) {
      return state.agents.find((a) => a.id === id) || null;
    }

    function getTask(id) {
      return state.tasks.find((t) => t.id === id) || null;
    }

    function areDepsSatisfied(task) {
      return task.deps.every((depId) => {
        const dep = getTask(depId);
        return dep && dep.status === "completed";
      });
    }

    function canAgentRunTask(agent, task) {
      if (agent.role === task.role) return true;
      // Allow coder to help with planner/reviewer fallback? Keep strict role match for clarity,
      // except researcher tasks can be picked up by any idle planner.
      if (task.role === "researcher" && agent.role === "planner") return true;
      return false;
    }

    function closeOpenSegment(agentId, taskId, status) {
      for (let i = state.segments.length - 1; i >= 0; i--) {
        const seg = state.segments[i];
        if (seg.agentId === agentId && seg.taskId === taskId && seg.status === "running") {
          seg.endTick = state.tick;
          seg.status = status;
          break;
        }
      }
    }

    function dispatchAvailableTasks() {
      const ready = state.tasks
        .filter((t) => t.status === "queued" && areDepsSatisfied(t))
        .sort((a, b) => a.priority - b.priority);

      for (const task of ready) {
        const agent = state.agents.find(
          (a) => a.status === "idle" && canAgentRunTask(a, task)
        );
        if (!agent) continue;

        agent.status = "running";
        agent.currentTaskId = task.id;
        task.status = "running";
        task.assignedAgentId = agent.id;
        if (task.startedAt === null) {
          task.startedAt = state.tick;
        }
        state.segments.push({
          agentId: agent.id,
          taskId: task.id,
          title: task.title,
          startTick: state.tick,
          endTick: state.tick + 1,
          status: "running",
        });
        logEvent("info", `${agent.name} started ${task.id}: "${task.title}"`);
      }
    }

    function step() {
      state.tick += 1;

      // Advance running agents
      for (const agent of state.agents) {
        if (agent.status !== "running" || !agent.currentTaskId) continue;

        const task = getTask(agent.currentTaskId);
        if (!task) {
          agent.status = "idle";
          agent.currentTaskId = null;
          continue;
        }

        // Handle injected fault
        if (agent.pendingFault) {
          agent.pendingFault = false;
          agent.failedCount += 1;
          closeOpenSegment(agent.id, task.id, "failed");
          agent.currentTaskId = null;
          agent.status = "idle";
          task.assignedAgentId = null;

          if (task.retries < state.maxRetries) {
            task.retries += 1;
            task.status = "queued";
            task.progress = Math.max(0, task.progress - 1);
            logEvent(
              "warn",
              `${agent.name} hit a transient error on ${task.id} — re-queued (retry ${task.retries}/${state.maxRetries}).`
            );
          } else {
            task.status = "failed";
            task.finishedAt = state.tick;
            logEvent(
              "error",
              `${agent.name} failed ${task.id} permanently after ${state.maxRetries} retries.`
            );
          }
          continue;
        }

        // Normal progress tick
        const tickTokens = task.tokensPerTick;
        const rate = COST_PER_1K_TOKENS[agent.role] ?? 0.005;
        const tickCost = (tickTokens / 1000) * rate;

        task.progress += 1;
        task.tokensUsed += tickTokens;
        agent.totalTokens += tickTokens;
        agent.totalCost += tickCost;

        // Extend active segment
        for (let i = state.segments.length - 1; i >= 0; i--) {
          const seg = state.segments[i];
          if (seg.agentId === agent.id && seg.taskId === task.id && seg.status === "running") {
            seg.endTick = state.tick;
            break;
          }
        }

        if (task.progress >= task.duration) {
          task.status = "completed";
          task.finishedAt = state.tick;
          task.assignedAgentId = null;
          closeOpenSegment(agent.id, task.id, "completed");

          agent.status = "idle";
          agent.currentTaskId = null;
          agent.completedCount += 1;
          logEvent("success", `${agent.name} completed ${task.id} (${task.tokensUsed.toLocaleString()} tokens).`);
        }
      }

      dispatchAvailableTasks();
      return getSnapshot();
    }

    function togglePauseAgent(agentId) {
      const agent = getAgent(agentId);
      if (!agent) return false;
      if (agent.status === "paused") {
        agent.status = agent.currentTaskId ? "running" : "idle";
        logEvent("info", `${agent.name} resumed.`);
      } else {
        agent.status = "paused";
        logEvent("warn", `${agent.name} paused by operator.`);
      }
      return true;
    }

    function injectFault(agentId) {
      const agent = getAgent(agentId);
      if (!agent || agent.status !== "running") return false;
      agent.pendingFault = true;
      logEvent("warn", `Fault injected on ${agent.name} (will trigger on next tick).`);
      return true;
    }

    function addTask({ title, role = "coder", duration = 4, tokensPerTick = 450, priority = 2, deps = [] }) {
      const id = `T-${state.nextTaskSeq++}`;
      const task = {
        id,
        title: String(title || "Untitled task").trim(),
        role,
        duration: Math.max(1, Number(duration) || 4),
        tokensPerTick: Math.max(50, Number(tokensPerTick) || 400),
        priority: Math.max(1, Math.min(3, Number(priority) || 2)),
        deps: Array.isArray(deps) ? [...deps] : [],
        status: "queued",
        assignedAgentId: null,
        progress: 0,
        retries: 0,
        tokensUsed: 0,
        startedAt: null,
        finishedAt: null,
      };
      state.tasks.push(task);
      logEvent("info", `Dispatched new task ${id} (${role}): "${task.title}"`);
      return task;
    }

    function retryTask(taskId) {
      const task = getTask(taskId);
      if (!task || task.status !== "failed") return false;
      task.status = "queued";
      task.retries = 0;
      task.progress = 0;
      task.finishedAt = null;
      logEvent("info", `Operator manually re-queued failed task ${taskId}.`);
      return true;
    }

    function getMetrics() {
      const totalTasks = state.tasks.length;
      const completedTasks = state.tasks.filter((t) => t.status === "completed").length;
      const failedTasks = state.tasks.filter((t) => t.status === "failed").length;
      const runningTasks = state.tasks.filter((t) => t.status === "running").length;
      const queuedTasks = state.tasks.filter((t) => t.status === "queued").length;
      const activeAgents = state.agents.filter((a) => a.status === "running").length;
      const pausedAgents = state.agents.filter((a) => a.status === "paused").length;
      const totalTokens = state.agents.reduce((sum, a) => sum + a.totalTokens, 0);
      const totalCost = state.agents.reduce((sum, a) => sum + a.totalCost, 0);
      const totalErrors = state.agents.reduce((sum, a) => sum + a.failedCount, 0);
      const completionPct = totalTasks === 0 ? 0 : Math.round((completedTasks / totalTasks) * 100);
      const isIdleDone = runningTasks === 0 && queuedTasks === 0;

      return {
        tick: state.tick,
        totalTasks,
        completedTasks,
        failedTasks,
        runningTasks,
        queuedTasks,
        activeAgents,
        pausedAgents,
        totalAgents: state.agents.length,
        totalTokens,
        totalCost,
        totalErrors,
        completionPct,
        isIdleDone,
      };
    }

    function getSnapshot() {
      return {
        tick: state.tick,
        agents: state.agents.map((a) => ({ ...a })),
        tasks: state.tasks.map((t) => ({ ...t, deps: [...t.deps] })),
        segments: state.segments.map((s) => ({ ...s })),
        events: state.events.slice(0, 30).map((e) => ({ ...e })),
        metrics: getMetrics(),
      };
    }

    // Kick off initial assignments at tick 0 so the UI immediately shows activity.
    dispatchAvailableTasks();

    return {
      step,
      addTask,
      retryTask,
      injectFault,
      togglePauseAgent,
      getMetrics,
      getSnapshot,
    };
  }

  return {
    createFleet,
    createDefaultAgents,
    createDefaultTasks,
    COST_PER_1K_TOKENS,
  };
});
