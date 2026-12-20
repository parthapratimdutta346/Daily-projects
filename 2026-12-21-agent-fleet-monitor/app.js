(function () {
  "use strict";

  const { createFleet } = window.FleetEngine;
  let fleet = createFleet();
  let timerId = null;

  const els = {
    liveDot: document.getElementById("liveDot"),
    tickBadge: document.getElementById("tickBadge"),
    playPauseBtn: document.getElementById("playPauseBtn"),
    stepBtn: document.getElementById("stepBtn"),
    resetBtn: document.getElementById("resetBtn"),
    speedSelect: document.getElementById("speedSelect"),
    kpiAgents: document.getElementById("kpiAgents"),
    kpiAgentsMeta: document.getElementById("kpiAgentsMeta"),
    kpiTasks: document.getElementById("kpiTasks"),
    kpiTasksMeta: document.getElementById("kpiTasksMeta"),
    kpiTokens: document.getElementById("kpiTokens"),
    kpiCost: document.getElementById("kpiCost"),
    kpiErrors: document.getElementById("kpiErrors"),
    kpiFailedMeta: document.getElementById("kpiFailedMeta"),
    timelineSvg: document.getElementById("timelineSvg"),
    agentList: document.getElementById("agentList"),
    taskList: document.getElementById("taskList"),
    eventLog: document.getElementById("eventLog"),
    dispatchForm: document.getElementById("dispatchForm"),
    taskTitle: document.getElementById("taskTitle"),
    taskRole: document.getElementById("taskRole"),
    taskDuration: document.getElementById("taskDuration"),
  };

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderTimeline(snapshot) {
    const svg = els.timelineSvg;
    const width = 860;
    const labelW = 140;
    const padRight = 24;
    const rowH = 34;
    const topPad = 24;
    const height = topPad + snapshot.agents.length * rowH + 22;
    const plotW = width - labelW - padRight;
    const maxTick = Math.max(18, snapshot.tick + 2);

    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

    const xFor = (t) => labelW + (t / maxTick) * plotW;
    const parts = [];

    // Vertical grid lines
    const gridStep = maxTick <= 24 ? 2 : Math.ceil(maxTick / 12);
    for (let t = 0; t <= maxTick; t += gridStep) {
      const x = xFor(t).toFixed(1);
      parts.push(`<line x1="${x}" y1="${topPad - 4}" x2="${x}" y2="${height - 16}" stroke="#1f2b48" stroke-width="1" />`);
      parts.push(`<text x="${x}" y="${topPad - 10}" fill="#6e80a8" font-size="10" text-anchor="middle">t${t}</text>`);
    }

    // Current playhead
    const curX = xFor(snapshot.tick).toFixed(1);
    parts.push(`<line x1="${curX}" y1="${topPad - 4}" x2="${curX}" y2="${height - 16}" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="3 3" />`);

    // Swimlanes
    snapshot.agents.forEach((agent, idx) => {
      const y = topPad + idx * rowH;
      parts.push(`<rect x="${labelW}" y="${y + 4}" width="${plotW}" height="${rowH - 8}" rx="5" fill="#131c33" />`);
      parts.push(`<circle cx="16" cy="${y + rowH / 2}" r="4.5" fill="${agent.color}" />`);
      parts.push(`<text x="28" y="${y + rowH / 2 + 4}" fill="#dbe6ff" font-size="11.5" font-weight="500">${escapeHtml(agent.name)}</text>`);
    });

    // Task segments
    snapshot.segments.forEach((seg) => {
      const idx = snapshot.agents.findIndex((a) => a.id === seg.agentId);
      if (idx === -1) return;
      const y = topPad + idx * rowH + 6;
      const x = xFor(seg.startTick);
      const end = Math.max(seg.endTick, seg.startTick + 0.6);
      const w = Math.max(8, xFor(end) - x);
      const fill =
        seg.status === "completed" ? "#10b981" :
        seg.status === "failed" ? "#ef4444" :
        "#6366f1";

      parts.push(
        `<g><title>${escapeHtml(seg.taskId)}: ${escapeHtml(seg.title)} (${seg.status})</title>` +
        `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${rowH - 12}" rx="4" fill="${fill}" fill-opacity="0.9" />` +
        (w > 42 ? `<text x="${(x + 6).toFixed(1)}" y="${y + 15}" fill="#f8fafc" font-size="10" font-family="ui-monospace, monospace">${escapeHtml(seg.taskId)}</text>` : "") +
        `</g>`
      );
    });

    svg.innerHTML = parts.join("");
  }

  function renderAgents(snapshot) {
    const taskMap = new Map(snapshot.tasks.map((t) => [t.id, t]));
    els.agentList.innerHTML = snapshot.agents
      .map((a) => {
        const task = a.currentTaskId ? taskMap.get(a.currentTaskId) : null;
        const pct = task ? Math.min(100, Math.round((task.progress / task.duration) * 100)) : 0;
        const pauseLabel = a.status === "paused" ? "Resume" : "Pause";
        return `
          <div class="agent-card">
            <div class="agent-top">
              <div class="agent-name">
                <span class="role-dot" style="background:${a.color}"></span>
                <span>${escapeHtml(a.name)}</span>
                <span class="badge badge-${a.status}">${a.status}</span>
              </div>
              <div class="agent-actions">
                <button class="btn btn-sm" data-action="pause" data-id="${a.id}">${pauseLabel}</button>
                <button class="btn btn-sm btn-warn" data-action="fault" data-id="${a.id}" ${a.status !== "running" ? "disabled" : ""}>Fault</button>
              </div>
            </div>
            <div class="agent-meta">
              <span>${task ? `${escapeHtml(task.id)} · ${escapeHtml(task.title)}` : "Waiting for ready " + a.role + " task"}</span>
              <span>${a.totalTokens.toLocaleString()} tok</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${pct === 100 ? "done" : ""}" style="width:${pct}%"></div>
            </div>
          </div>`;
      })
      .join("");
  }

  function renderTasks(snapshot) {
    els.taskList.innerHTML = snapshot.tasks
      .map((t) => {
        const pct = Math.min(100, Math.round((t.progress / t.duration) * 100));
        const depLabel = t.deps.length ? `deps: ${t.deps.join(", ")}` : "root";
        const retryBtn = t.status === "failed"
          ? `<button class="btn btn-sm" data-action="retry" data-id="${t.id}">Retry</button>`
          : "";
        return `
          <div class="task-row">
            <div class="task-top">
              <strong>${escapeHtml(t.id)} · ${escapeHtml(t.title)}</strong>
              <span class="badge badge-${t.status}">${t.status}</span>
            </div>
            <div class="task-meta">
              <span>${t.role} · ${t.progress}/${t.duration} ticks · ${depLabel}${t.retries ? ` · retries: ${t.retries}` : ""}</span>
              ${retryBtn}
            </div>
            <div class="progress-track">
              <div class="progress-fill ${t.status === "completed" ? "done" : ""}" style="width:${pct}%"></div>
            </div>
          </div>`;
      })
      .join("");
  }

  function renderLog(snapshot) {
    els.eventLog.innerHTML = snapshot.events
      .map(
        (e) =>
          `<li class="${e.level}"><span class="event-tick">[t${e.tick}]</span>${escapeHtml(e.message)}</li>`
      )
      .join("");
  }

  function render() {
    const snapshot = fleet.getSnapshot();
    const m = snapshot.metrics;

    els.tickBadge.textContent = `Tick ${m.tick}`;
    els.kpiAgents.textContent = `${m.activeAgents} / ${m.totalAgents}`;
    els.kpiAgentsMeta.textContent = `${m.pausedAgents} paused`;
    els.kpiTasks.textContent = `${m.completedTasks} / ${m.totalTasks}`;
    els.kpiTasksMeta.textContent = `${m.completionPct}% complete`;
    els.kpiTokens.textContent = m.totalTokens.toLocaleString();
    els.kpiCost.textContent = `$${m.totalCost.toFixed(3)}`;
    els.kpiErrors.textContent = String(m.totalErrors);
    els.kpiFailedMeta.textContent = `${m.failedTasks} failed permanently`;

    renderTimeline(snapshot);
    renderAgents(snapshot);
    renderTasks(snapshot);
    renderLog(snapshot);

    if (timerId !== null && m.isIdleDone) {
      stop();
    }
  }

  function start() {
    if (timerId !== null) return;
    const intervalMs = Number(els.speedSelect.value) || 750;
    timerId = window.setInterval(() => {
      fleet.step();
      render();
    }, intervalMs);
    els.playPauseBtn.textContent = "Pause";
    els.liveDot.classList.add("active");
  }

  function stop() {
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
    els.playPauseBtn.textContent = "Play";
    els.liveDot.classList.remove("active");
  }

  els.playPauseBtn.addEventListener("click", () => {
    if (timerId !== null) stop();
    else start();
  });

  els.stepBtn.addEventListener("click", () => {
    fleet.step();
    render();
  });

  els.resetBtn.addEventListener("click", () => {
    stop();
    fleet = createFleet();
    render();
  });

  els.speedSelect.addEventListener("change", () => {
    if (timerId !== null) {
      stop();
      start();
    }
  });

  els.agentList.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const { action, id } = btn.dataset;
    if (action === "pause") fleet.togglePauseAgent(id);
    if (action === "fault") fleet.injectFault(id);
    render();
  });

  els.taskList.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action='retry']");
    if (!btn) return;
    fleet.retryTask(btn.dataset.id);
    render();
  });

  els.dispatchForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const title = els.taskTitle.value.trim();
    if (!title) return;
    fleet.addTask({
      title,
      role: els.taskRole.value,
      duration: Number(els.taskDuration.value) || 4,
      tokensPerTick: 420,
      priority: 1,
    });
    els.taskTitle.value = "";
    render();
  });

  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
    if (e.code === "Space") {
      e.preventDefault();
      if (timerId !== null) stop();
      else start();
    } else if (e.key.toLowerCase() === "s") {
      fleet.step();
      render();
    } else if (e.key.toLowerCase() === "r") {
      stop();
      fleet = createFleet();
      render();
    }
  });

  render();
})();
