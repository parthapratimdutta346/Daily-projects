# Regex Railroad Lab (HTML/CSS/JavaScript)

Zero-dependency interactive browser tool to parse regular expressions into **SVG railroad diagrams**, inspect highlighted matches & capture groups, and detect potential **backtracking / ReDoS risks**.

## Features

- **Pure JS regex parser & SVG railroad renderer** (`engine.js`): Supports literals, character classes (`[...]`), escapes (`\d`, `\w`, `\s`, `\b`), anchors (`^`, `$`), wildcards (`.`), capturing & non-capturing groups, alternations (`|`), and quantifiers (`*`, `+`, `?`, `{m,n}`, lazy `?`).
- **Live match & capture group debugger**: Supports `g`, `i`, `m`, and `s` flags with inline `<mark>` highlighting and span table.
- **ReDoS / backtracking linter**: Flags nested quantifiers (e.g., `(a+)+`) and multiple greedy `.*` segments.
- **One-click presets**: SemVer, Email, ISO Date, Hex Color, and ReDoS Risk.

## Run in Browser

Open `index.html` directly in any modern browser (no build step or server required):

```powershell
start index.html
```

## Run Verification Tests

```bash
node --test engine.test.js
```
