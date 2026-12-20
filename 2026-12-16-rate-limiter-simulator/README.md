# Rate Limiter & Traffic Shaping Lab

A zero-dependency interactive **HTML / CSS / JavaScript** simulator that visualizes and compares four classic API rate-limiting algorithms side by side:

- **Token Bucket** — Allows bursts up to capacity while refilling continuously at a configured rate.
- **Leaky Bucket** — Enforces smooth steady drain from a bounded queue.
- **Fixed Window Counter** — Resets counters on fixed interval boundaries (includes a one-click **Boundary Spike Demo** to observe the 2× edge-burst problem).
- **Sliding Window Log** — Tracks exact trailing timestamps to prevent fixed-window edge spikes.

## Run in Browser

### Option 1: Open Directly (No Server Needed)
Open `index.html` directly in any modern browser (`file://` is supported — no bundler or build step required).

### Option 2: Local Static Server
```bash
cd 2026-12-16-rate-limiter-simulator
python -m http.server 8000
# Open http://localhost:8000/
```

### Option 3: Live Link (GitHub Pages / HTML Preview)
Once pushed to GitHub (`main` branch):
- **GitHub Pages** (if enabled in Repository Settings → Pages → `main` `/ (root)`):
  `https://parthapratimdutta346.github.io/daily-projects/2026-12-16-rate-limiter-simulator/`
- **GitHub Repository Folder**:
  `https://github.com/parthapratimdutta346/daily-projects/tree/main/2026-12-16-rate-limiter-simulator`

## Run Automated Verification Tests

The core engine (`src/limiters.js`) works identically in the browser and Node.js:

```bash
cd 2026-12-16-rate-limiter-simulator
node --test test/limiters.test.js
```
