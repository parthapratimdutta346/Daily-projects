# B+ Tree Index Visualizer (HTML/CSS/JavaScript)

Zero-dependency interactive **B+ Tree** index engine and SVG visualizer supporting configurable tree order (`3..6`), insertions with leaf copy-up and internal push-up splits, deletions with sibling borrow/merge rebalancing, linked-leaf range scans, and live structural invariant verification.

## Features

- **Pure-JS B+ Tree Engine (`bplus_tree.js`)**: Works in both the browser and Node.js. Implements `insert`, `delete`, `search`, `rangeQuery`, and `validateInvariants` (equal leaf depth, occupancy bounds, sorted keys, separator bounds, and linked-leaf consistency).
- **Interactive SVG Visualizer (`index.html`, `styles.css`, `app.js`)**: Renders internal nodes, linked leaf nodes (with dashed `next` pointers), active search/insert/range paths, live fill-factor metrics, and an operation trace log.
- **Automated Test Suite (`bplus_tree.test.js`)**: Verifies splits, range queries, borrow/merge rebalancing, root collapse, and randomized workloads across orders `3..6`.

## Usage

Open `index.html` directly in any browser, or serve the folder locally:

```bash
npx serve .
```

## Run Tests

```bash
node --test bplus_tree.test.js
```
