(function () {
  "use strict";

  var Engine = window.RateLimiterEngine;
  var ALGO_KEYS = ["tokenBucket", "leakyBucket", "fixedWindow", "slidingWindow"];
  var TIMELINE_WINDOW_MS = 12000;
  var MAX_LOG_ROWS = 14;

  var dom = {
    capacityInput: document.getElementById("capacityInput"),
    rateInput: document.getElementById("rateInput"),
    windowInput: document.getElementById("windowInput"),
    rpsInput: document.getElementById("rpsInput"),
    capacityVal: document.getElementById("capacityVal"),
    rateVal: document.getElementById("rateVal"),
    windowVal: document.getElementById("windowVal"),
    rpsVal: document.getElementById("rpsVal"),
    sendOneBtn: document.getElementById("sendOneBtn"),
    burst5Btn: document.getElementById("burst5Btn"),
    burst12Btn: document.getElementById("burst12Btn"),
    boundaryDemoBtn: document.getElementById("boundaryDemoBtn"),
    resetBtn: document.getElementById("resetBtn"),
    globalSummary: document.getElementById("globalSummary"),
    traceBody: document.getElementById("traceBody")
  };

  var state = {
    startMs: Date.now(),
    totalSent: 0,
    events: {
      tokenBucket: [],
      leakyBucket: [],
      fixedWindow: [],
      slidingWindow: []
    },
    traceRows: [],
    autoTimer: null,
    boundaryTimers: [],
    suite: null
  };

  function readConfig() {
    return {
      capacity: Number(dom.capacityInput.value),
      ratePerSec: Number(dom.rateInput.value),
      windowMs: Number(dom.windowInput.value),
      initialNowMs: Date.now()
    };
  }

  function updateControlLabels() {
    var cfg = readConfig();
    var rps = Number(dom.rpsInput.value);
    dom.capacityVal.textContent = cfg.capacity + " req";
    dom.rateVal.textContent = cfg.ratePerSec.toFixed(1) + " req/s";
    dom.windowVal.textContent = cfg.windowMs + " ms";
    dom.rpsVal.textContent = rps === 0 ? "Off (0 req/s)" : rps + " req/s";
  }

  function clearScheduledTraffic() {
    if (state.autoTimer !== null) {
      clearInterval(state.autoTimer);
      state.autoTimer = null;
    }
    state.boundaryTimers.forEach(function (id) {
      clearTimeout(id);
    });
    state.boundaryTimers = [];
  }

  function rebuildSuite() {
    updateControlLabels();
    state.suite = new Engine.RateLimiterSuite(readConfig());
    state.startMs = Date.now();
    state.totalSent = 0;
    state.traceRows = [];
    ALGO_KEYS.forEach(function (key) {
      state.events[key] = [];
    });
    renderTrace();
    renderUI();
  }

  function sendBurst(count) {
    var now = Date.now();
    for (var i = 0; i < count; i += 1) {
      dispatchSingle(now);
    }
    renderTrace();
    renderUI();
  }

  function dispatchSingle(nowMs) {
    var now = nowMs || Date.now();
    var result = state.suite.sendRequest(now);
    state.totalSent += 1;

    ALGO_KEYS.forEach(function (key) {
      state.events[key].push({
        t: now,
        allowed: result[key].allowed
      });
      if (state.events[key].length > 300) {
        state.events[key].shift();
      }
    });

    state.traceRows.unshift({
      seq: state.totalSent,
      elapsedMs: Math.max(0, now - state.startMs),
      result: result
    });
    if (state.traceRows.length > MAX_LOG_ROWS) {
      state.traceRows.pop();
    }
  }

  function formatDecisionPill(decision) {
    if (decision.allowed) {
      return '<span class="pill-ok">200 OK (' + decision.remaining + " left)</span>";
    }
    return '<span class="pill-429">429 (&rarr; ' + decision.retryAfterMs + "ms)</span>";
  }

  function renderTrace() {
    if (state.traceRows.length === 0) {
      dom.traceBody.innerHTML =
        '<tr><td colspan="6" class="empty-row">Click "Send 1 Request", trigger a burst, or raise Auto Traffic RPS to inspect decisions.</td></tr>';
      return;
    }

    dom.traceBody.innerHTML = state.traceRows
      .map(function (row) {
        return (
          "<tr>" +
          "<td>#" + row.seq + "</td>" +
          "<td>+" + row.elapsedMs + " ms</td>" +
          "<td>" + formatDecisionPill(row.result.tokenBucket) + "</td>" +
          "<td>" + formatDecisionPill(row.result.leakyBucket) + "</td>" +
          "<td>" + formatDecisionPill(row.result.fixedWindow) + "</td>" +
          "<td>" + formatDecisionPill(row.result.slidingWindow) + "</td>" +
          "</tr>"
        );
      })
      .join("");
  }

  function formatRate(stats) {
    var total = stats.allowed + stats.rejected;
    if (total === 0) {
      return "100%";
    }
    return Math.round((stats.allowed / total) * 100) + "%";
  }

  function drawTimeline(canvasId, events, now) {
    var canvas = document.getElementById(canvasId);
    var ctx = canvas.getContext("2d");
    var w = canvas.width;
    var h = canvas.height;
    var cutoff = now - TIMELINE_WINDOW_MS;

    ctx.clearRect(0, 0, w, h);

    // Subtle vertical grid lines every 3 seconds
    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = 1;
    for (var s = 1; s <= 3; s += 1) {
      var gx = (w / 4) * s;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }

    // Center divider between allowed (top) and rejected (bottom)
    ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    for (var i = 0; i < events.length; i += 1) {
      var ev = events[i];
      if (ev.t < cutoff) {
        continue;
      }
      var x = ((ev.t - cutoff) / TIMELINE_WINDOW_MS) * (w - 8) + 4;
      ctx.strokeStyle = ev.allowed ? "#10b981" : "#f43f5e";
      ctx.lineWidth = 3;
      ctx.beginPath();
      if (ev.allowed) {
        ctx.moveTo(x, h / 2 - 4);
        ctx.lineTo(x, 12);
      } else {
        ctx.moveTo(x, h / 2 + 4);
        ctx.lineTo(x, h - 12);
      }
      ctx.stroke();
    }
  }

  function renderUI() {
    var now = Date.now();
    var snaps = state.suite.snapshots(now);

    dom.globalSummary.innerHTML = "Total Sent: <strong>" + state.totalSent + "</strong>";

    document.getElementById("tokenBucketState").textContent =
      snaps.tokenBucket.tokens.toFixed(1) + " / " + snaps.tokenBucket.capacity + " tokens";
    document.getElementById("leakyBucketState").textContent =
      snaps.leakyBucket.queueLevel.toFixed(1) + " / " + snaps.leakyBucket.capacity + " queued";
    document.getElementById("fixedWindowState").textContent =
      snaps.fixedWindow.count + " / " + snaps.fixedWindow.limit + " (" +
      Math.ceil(snaps.fixedWindow.resetsInMs / 100) / 10 + "s)";
    document.getElementById("slidingWindowState").textContent =
      snaps.slidingWindow.count + " / " + snaps.slidingWindow.limit + " active";

    ALGO_KEYS.forEach(function (key) {
      var snap = snaps[key];
      var pct = Math.max(0, Math.min(100, Math.round(snap.fillRatio * 100)));
      document.getElementById(key + "Meter").style.width = pct + "%";
      document.getElementById(key + "Allowed").textContent = snap.stats.allowed;
      document.getElementById(key + "Rejected").textContent = snap.stats.rejected;
      document.getElementById(key + "Rate").textContent = formatRate(snap.stats);
      drawTimeline(key + "Canvas", state.events[key], now);
    });
  }

  function updateAutoTraffic() {
    if (state.autoTimer !== null) {
      clearInterval(state.autoTimer);
      state.autoTimer = null;
    }
    var rps = Number(dom.rpsInput.value);
    updateControlLabels();
    if (rps > 0) {
      var intervalMs = Math.max(50, Math.round(1000 / rps));
      state.autoTimer = setInterval(function () {
        dispatchSingle(Date.now());
        renderTrace();
      }, intervalMs);
    }
  }

  function runBoundaryDemo() {
    clearScheduledTraffic();
    dom.rpsInput.value = "0";
    updateControlLabels();

    var cfg = readConfig();
    var now = Date.now();
    var windowEnd = (Math.floor(now / cfg.windowMs) + 1) * cfg.windowMs;
    var waitUntilPreEdge = Math.max(50, windowEnd - now - 160);
    var burstSize = cfg.capacity;

    var t1 = setTimeout(function () {
      sendBurst(burstSize);
    }, waitUntilPreEdge);

    var t2 = setTimeout(function () {
      sendBurst(burstSize);
    }, waitUntilPreEdge + 260);

    state.boundaryTimers.push(t1, t2);
  }

  function applyPreset(name) {
    clearScheduledTraffic();
    if (name === "steady") {
      dom.capacityInput.value = "6";
      dom.rateInput.value = "3";
      dom.windowInput.value = "3000";
      dom.rpsInput.value = "3";
    } else if (name === "burst") {
      dom.capacityInput.value = "8";
      dom.rateInput.value = "2";
      dom.windowInput.value = "5000";
      dom.rpsInput.value = "0";
    } else if (name === "strict") {
      dom.capacityInput.value = "3";
      dom.rateInput.value = "1";
      dom.windowInput.value = "4000";
      dom.rpsInput.value = "4";
    }
    rebuildSuite();
    updateAutoTraffic();
  }

  [dom.capacityInput, dom.rateInput, dom.windowInput].forEach(function (input) {
    input.addEventListener("input", function () {
      rebuildSuite();
    });
  });

  dom.rpsInput.addEventListener("input", updateAutoTraffic);

  dom.sendOneBtn.addEventListener("click", function () {
    sendBurst(1);
  });
  dom.burst5Btn.addEventListener("click", function () {
    sendBurst(5);
  });
  dom.burst12Btn.addEventListener("click", function () {
    sendBurst(12);
  });
  dom.boundaryDemoBtn.addEventListener("click", runBoundaryDemo);

  dom.resetBtn.addEventListener("click", function () {
    clearScheduledTraffic();
    dom.rpsInput.value = "0";
    rebuildSuite();
  });

  document.querySelectorAll("[data-preset]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      applyPreset(btn.getAttribute("data-preset"));
    });
  });

  rebuildSuite();
  setInterval(renderUI, 80);
})();
