(function () {
  'use strict';

  const Engine = window.RateLimiterEngine;
  if (!Engine) return;

  const state = {
    algorithm: 'fixed-window',
    limit: 5,
    windowSec: 5,
    ratePerSec: 1,
    activePreset: 'boundary-spike',
    timestamps: [],
    virtualClockMs: 0,
    selectedEventId: null,
    replayTimer: null,
    visibleCount: null
  };

  const els = {
    algorithmSelect: document.getElementById('algorithm-select'),
    algorithmSummary: document.getElementById('algorithm-summary'),
    limitInput: document.getElementById('limit-input'),
    limitValue: document.getElementById('limit-value'),
    windowInput: document.getElementById('window-input'),
    windowValue: document.getElementById('window-value'),
    rateInput: document.getElementById('rate-input'),
    rateValue: document.getElementById('rate-value'),
    virtualClock: document.getElementById('virtual-clock'),
    traceCount: document.getElementById('trace-count'),
    timelineTitle: document.getElementById('timeline-title'),
    focusedKpis: document.getElementById('focused-kpis'),
    timelineSvg: document.getElementById('timeline-svg'),
    comparisonGrid: document.getElementById('comparison-grid'),
    eventTbody: document.getElementById('event-tbody'),
    headersPreview: document.getElementById('headers-preview'),
    latestStatusPill: document.getElementById('latest-status-pill'),
    btnPlay: document.getElementById('btn-play'),
    btnReset: document.getElementById('btn-reset'),
    btnAdvanceTime: document.getElementById('btn-advance-time')
  };

  function getConfig() {
    return {
      limit: state.limit,
      capacity: state.limit,
      windowSec: state.windowSec,
      ratePerSec: state.ratePerSec
    };
  }

  function stopReplay() {
    if (state.replayTimer !== null) {
      window.clearInterval(state.replayTimer);
      state.replayTimer = null;
    }
    state.visibleCount = null;
  }

  function loadPreset(presetName) {
    stopReplay();
    state.activePreset = presetName;
    state.timestamps = Engine.generateTrafficPreset(presetName, {
      limit: state.limit,
      windowSec: state.windowSec
    });
    const lastTs = state.timestamps.length > 0 ? state.timestamps[state.timestamps.length - 1] : 0;
    state.virtualClockMs = lastTs + 300;
    state.selectedEventId = state.timestamps.length;
    updatePresetChips();
    render();
  }

  function updatePresetChips() {
    document.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === state.activePreset);
    });
  }

  function renderTimeline(sim, visibleEvents) {
    const svg = els.timelineSvg;
    const width = 820;
    const height = 270;
    const pad = { left: 48, right: 24, top: 24, bottom: 38 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const allEvents = sim.events;
    const maxTs = Math.max(
      state.windowSec * 2000,
      state.virtualClockMs,
      allEvents.length > 0 ? allEvents[allEvents.length - 1].tsMs + 500 : 10000
    );

    const xFor = (ts) => pad.left + (ts / maxTs) * plotW;
    const yForRatio = (ratio) => pad.top + (1 - Math.min(1, Math.max(0, ratio))) * plotH;

    const parts = [];

    // Grid lines
    for (let pct = 0; pct <= 100; pct += 25) {
      const y = yForRatio(pct / 100);
      parts.push(
        `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="#1e293b" stroke-dasharray="3 3" />`,
        `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#64748b" font-size="11" font-family="monospace">${pct}%</text>`
      );
    }

    // Fixed window boundary guides
    const windowMs = state.windowSec * 1000;
    for (let w = 0; w <= maxTs; w += windowMs) {
      const x = xFor(w);
      parts.push(
        `<line x1="${x}" y1="${pad.top}" x2="${x}" y2="${height - pad.bottom}" stroke="#334155" stroke-width="1" stroke-dasharray="4 4" />`,
        `<text x="${x}" y="${height - 14}" text-anchor="middle" fill="#94a3b8" font-size="11" font-family="monospace">${(w / 1000).toFixed(0)}s</text>`
      );
    }

    // Saturation step/polyline
    if (visibleEvents.length > 0) {
      const linePoints = visibleEvents
        .map((ev) => `${xFor(ev.tsMs).toFixed(1)},${yForRatio(ev.fillRatio).toFixed(1)}`)
        .join(' ');
      parts.push(
        `<polyline fill="none" stroke="#38bdf8" stroke-width="2.2" points="${linePoints}" />`
      );
    }

    // Request dots
    visibleEvents.forEach((ev) => {
      const cx = xFor(ev.tsMs);
      const cy = ev.allowed ? pad.top + 14 : height - pad.bottom - 14;
      const color = ev.allowed ? '#22c55e' : '#f43f5e';
      const isSelected = ev.id === state.selectedEventId;
      parts.push(
        `<circle cx="${cx.toFixed(1)}" cy="${cy}" r="${isSelected ? 6.5 : 4.5}" fill="${color}" stroke="${isSelected ? '#f8fafc' : '#0b1120'}" stroke-width="${isSelected ? 2 : 1.2}" data-event-id="${ev.id}" style="cursor:pointer">` +
          `<title>#${ev.id} @ ${(ev.tsMs / 1000).toFixed(2)}s -> ${ev.status}</title>` +
        `</circle>`
      );
    });

    // Legend labels
    parts.push(
      `<text x="${pad.left + 6}" y="${pad.top + 12}" fill="#22c55e" font-size="11" font-family="monospace">200 OK</text>`,
      `<text x="${pad.left + 6}" y="${height - pad.bottom - 8}" fill="#f43f5e" font-size="11" font-family="monospace">429 THROTTLED</text>`
    );

    svg.innerHTML = parts.join('');
    svg.querySelectorAll('circle[data-event-id]').forEach((circle) => {
      circle.addEventListener('click', () => {
        state.selectedEventId = Number(circle.dataset.eventId);
        render();
      });
    });
  }

  function renderComparison(comparisons) {
    els.comparisonGrid.innerHTML = comparisons
      .map((sim) => {
        const total = Math.max(1, sim.summary.total);
        const okPct = (sim.summary.allowed / total) * 100;
        const errPct = 100 - okPct;
        const selected = sim.algorithm === state.algorithm;
        const flagHtml = sim.summary.boundarySpikeDetected
          ? `<span class="spike-flag">Peak ${sim.summary.peakRollingAllowed}/${sim.config.limit}</span>`
          : `<span class="safe-flag">Peak ${sim.summary.peakRollingAllowed}/${sim.config.limit}</span>`;

        return `
          <article class="compare-card ${selected ? 'selected' : ''}" data-alg="${sim.algorithm}">
            <div class="compare-top">
              <h3>${sim.meta.name}</h3>
              ${flagHtml}
            </div>
            <div class="bar-track" aria-hidden="true">
              <div class="bar-ok" style="width:${okPct.toFixed(1)}%"></div>
              <div class="bar-err" style="width:${errPct.toFixed(1)}%"></div>
            </div>
            <div class="compare-stats">
              <span>OK: ${sim.summary.allowed}</span>
              <span>429: ${sim.summary.rejected}</span>
              <span>Allow: ${sim.summary.allowRate}%</span>
            </div>
          </article>
        `;
      })
      .join('');

    els.comparisonGrid.querySelectorAll('.compare-card').forEach((card) => {
      card.addEventListener('click', () => {
        state.algorithm = card.dataset.alg;
        els.algorithmSelect.value = state.algorithm;
        render();
      });
    });
  }

  function renderTableAndHeaders(visibleEvents) {
    if (visibleEvents.length === 0) {
      els.eventTbody.innerHTML =
        '<tr><td colspan="6" class="hint">No requests in trace. Pick a preset or inject requests.</td></tr>';
      els.headersPreview.textContent = 'Trigger or select a request to inspect headers.';
      els.latestStatusPill.textContent = '--';
      els.latestStatusPill.className = 'status-pill';
      return;
    }

    const selected =
      visibleEvents.find((ev) => ev.id === state.selectedEventId) ||
      visibleEvents[visibleEvents.length - 1];

    els.eventTbody.innerHTML = visibleEvents
      .slice()
      .reverse()
      .map((ev) => {
        const pillClass = ev.allowed ? 'ok' : 'err';
        const isSelected = ev.id === selected.id;
        return `
          <tr class="${isSelected ? 'selected' : ''}" data-row-id="${ev.id}">
            <td class="mono">#${ev.id}</td>
            <td class="mono">${(ev.tsMs / 1000).toFixed(2)}s</td>
            <td><span class="status-pill ${pillClass}">${ev.status}</span></td>
            <td class="mono">${ev.remaining}/${ev.limit}</td>
            <td class="mono">${Math.round(ev.fillRatio * 100)}%</td>
            <td>${ev.detail}</td>
          </tr>
        `;
      })
      .join('');

    els.eventTbody.querySelectorAll('tr[data-row-id]').forEach((row) => {
      row.addEventListener('click', () => {
        state.selectedEventId = Number(row.dataset.rowId);
        render();
      });
    });

    els.latestStatusPill.textContent = `HTTP ${selected.status}`;
    els.latestStatusPill.className = `status-pill ${selected.allowed ? 'ok' : 'err'}`;
    els.headersPreview.textContent = JSON.stringify(selected.headers, null, 2);
  }

  function render() {
    const config = getConfig();
    const meta = Engine.ALGORITHMS[state.algorithm];

    els.algorithmSummary.textContent = meta.summary;
    els.limitValue.textContent = String(state.limit);
    els.windowValue.textContent = `${state.windowSec}s`;
    els.rateValue.textContent = `${state.ratePerSec.toFixed(1)} req/s`;
    els.virtualClock.textContent = `${(state.virtualClockMs / 1000).toFixed(2)}s`;
    els.traceCount.textContent = String(state.timestamps.length);
    els.timelineTitle.textContent = `${meta.name} Timeline`;

    const comparisons = Engine.compareAlgorithms(config, state.timestamps);
    const focused = comparisons.find((c) => c.algorithm === state.algorithm);
    const visibleEvents =
      state.visibleCount === null
        ? focused.events
        : focused.events.slice(0, state.visibleCount);

    els.focusedKpis.innerHTML = [
      `<span class="kpi-chip">Allowed<strong>${focused.summary.allowed}</strong></span>`,
      `<span class="kpi-chip">Throttled<strong>${focused.summary.rejected}</strong></span>`,
      `<span class="kpi-chip">Allow Rate<strong>${focused.summary.allowRate}%</strong></span>`,
      `<span class="kpi-chip">Peak / ${state.windowSec}s<strong>${focused.summary.peakRollingAllowed}</strong></span>`
    ].join('');

    renderTimeline(focused, visibleEvents);
    renderComparison(comparisons);
    renderTableAndHeaders(visibleEvents);
  }

  // Event bindings
  els.algorithmSelect.addEventListener('change', (e) => {
    state.algorithm = e.target.value;
    render();
  });

  els.limitInput.addEventListener('input', (e) => {
    state.limit = Number(e.target.value);
    if (state.activePreset) {
      loadPreset(state.activePreset);
    } else {
      render();
    }
  });

  els.windowInput.addEventListener('input', (e) => {
    state.windowSec = Number(e.target.value);
    if (state.activePreset) {
      loadPreset(state.activePreset);
    } else {
      render();
    }
  });

  els.rateInput.addEventListener('input', (e) => {
    state.ratePerSec = Number(e.target.value);
    render();
  });

  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => loadPreset(btn.dataset.preset));
  });

  document.querySelectorAll('[data-burst]').forEach((btn) => {
    btn.addEventListener('click', () => {
      stopReplay();
      state.activePreset = null;
      updatePresetChips();
      const count = Number(btn.dataset.burst);
      for (let i = 0; i < count; i += 1) {
        state.virtualClockMs += 60;
        state.timestamps.push(state.virtualClockMs);
      }
      state.selectedEventId = state.timestamps.length;
      render();
    });
  });

  els.btnAdvanceTime.addEventListener('click', () => {
    stopReplay();
    state.virtualClockMs += 2000;
    render();
  });

  els.btnReset.addEventListener('click', () => {
    stopReplay();
    state.activePreset = null;
    state.timestamps = [];
    state.virtualClockMs = 0;
    state.selectedEventId = null;
    updatePresetChips();
    render();
  });

  els.btnPlay.addEventListener('click', () => {
    if (state.timestamps.length === 0) return;
    stopReplay();
    state.visibleCount = 1;
    render();
    state.replayTimer = window.setInterval(() => {
      if (state.visibleCount >= state.timestamps.length) {
        stopReplay();
        render();
        return;
      }
      state.visibleCount += 1;
      state.selectedEventId = state.visibleCount;
      render();
    }, 160);
  });

  // Boot with boundary-spike preset to immediately showcase algorithm differences
  loadPreset('boundary-spike');
})();
