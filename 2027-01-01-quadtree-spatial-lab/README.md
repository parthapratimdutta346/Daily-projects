# Quadtree Spatial Index Lab (HTML/CSS/JavaScript)

Zero-dependency interactive 2D **Region Quadtree** spatial indexing engine and visual debugger. Compare quadtree spatial pruning directly against brute-force linear scans across rectangle range queries, circular range queries, best-first branch-and-bound k-Nearest Neighbors (k-NN), and real-time particle collision sweeps.

## Features

- **Pure-JS Spatial Engine (`quadtree.js`)**: Works in both the browser and Node.js.
  - Configurable leaf `capacity` (`1..12`) and `maxDepth` guard for duplicate coordinates.
  - Dynamic **quadrant subdivision** (`NW`, `NE`, `SW`, `SE`) and **bottom-up quadrant collapse** on point deletion.
  - **Rectangle & Circle Range Queries** with visited/pruned node tracking and point distance check counts.
  - **Best-First Branch-and-Bound k-NN** using a min-heap priority queue ordered by minimum squared distance to quadrant bounds.
  - **Spatial Collision Sweep (`findCollisions`)** and structural `validateInvariants()` verifier.
- **Interactive Viewport (`index.html`, `styles.css`, `app.js`)**:
  - Modes for **Insert**, **Rect Query**, **Circle Query**, **k-NN**, and **Delete**.
  - Live telemetry comparing quadtree distance checks against brute-force checks (`speedup factor`).
  - Interactive **Tree Hierarchy** inspector (hover any node to spotlight its bounding box on the canvas) and **Operation Trace** log.
  - Deterministic seeded presets (`Clustered Cities`, `Galaxy Spiral`, `Diagonal Corridor`, `Uniform Random`) plus an **Animate + Collisions** simulation mode.
- **Automated Test Suite (`quadtree.test.js`)**: Verifies invariants, subdivision, collapse-on-delete, and exact parity with brute-force baselines across randomized rectangle, circle, k-NN, and collision workloads.

## Usage

Open `index.html` directly in any browser, or serve the folder locally:

```bash
npx serve .
```

## Run Tests

```bash
cd 2027-01-01-quadtree-spatial-lab
node --test quadtree.test.js
```
