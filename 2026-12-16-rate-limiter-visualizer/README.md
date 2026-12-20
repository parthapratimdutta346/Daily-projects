# API Rate Limiter & Burst Visualizer

An interactive, zero-dependency **HTML / CSS / JavaScript** lab for visualizing and comparing four classic API rate-limiting algorithms against bursty traffic patterns and window-boundary spikes.

## Features

- **4 Rate Limiting Algorithms** implemented in [`src/rateLimiter.js`](./src/rateLimiter.js):
  - **Token Bucket** — accommodates controlled bursts up to bucket capacity while enforcing a steady average refill rate.
  - **Leaky Bucket** — smooths spikes with a metered queue that drains at a constant rate.
  - **Fixed Window Counter** — resets counters on discrete boundaries (demonstrating the classic 2x boundary spike vulnerability).
  - **Sliding Window Log** — tracks exact request timestamps over a rolling interval to eliminate boundary bursts.
- **Traffic Presets & Manual Burst Injector**:
  - Presets: *Boundary Spike (2x)*, *Flash Crowd*, *Steady Stream*, and *Periodic Bursts*.
  - Inject `+1`, `+3`, or `+6` requests onto a live virtual clock, or step time forward (`+2s Wait`).
- **Visual SVG Timeline & Side-by-Side Comparison**:
  - Plots `200 OK` vs `429 Too Many Requests` decisions alongside bucket/window saturation percentage.
  - Compares all 4 algorithms on the exact same trace and flags rolling-window boundary spikes.
  - Inspect standard `X-RateLimit-*` and `Retry-After` HTTP headers for any request in the log.

## Run in Browser

Open [`index.html`](./index.html) directly in any modern browser, or serve the folder locally:

```bash
python -m http.server 8080
```

Then visit `http://localhost:8080`.

## Run Verification Tests

The core simulation engine is shared between the browser UI and Node.js (`node >= 18`):

```bash
node --test test/rateLimiter.test.js
```
