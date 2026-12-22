#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { evaluateCache, parseCacheControl, simulateTimeline } = require("./cache_evaluator");

function parseArgs(argv) {
  const args = { _: [], headers: [], reqHeaders: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--json") {
      args.json = true;
    } else if (token === "--private") {
      args.sharedCache = false;
    } else if (token === "--shared") {
      args.sharedCache = true;
    } else if (token === "--status" && i + 1 < argv.length) {
      args.status = Number.parseInt(argv[++i], 10);
    } else if (token === "--elapsed" && i + 1 < argv.length) {
      args.elapsedSeconds = Number.parseInt(argv[++i], 10);
    } else if (token === "--timeline" && i + 1 < argv.length) {
      args.timeline = argv[++i].split(",").map((n) => Number.parseInt(n.trim(), 10));
    } else if ((token === "-H" || token === "--res-header") && i + 1 < argv.length) {
      args.headers.push(argv[++i]);
    } else if ((token === "-R" || token === "--req-header") && i + 1 < argv.length) {
      args.reqHeaders.push(argv[++i]);
    } else if (token === "--file" && i + 1 < argv.length) {
      args.file = argv[++i];
    } else if (token === "--help" || token === "-h") {
      args.help = true;
    } else {
      args._.push(token);
    }
  }
  return args;
}

function parseHeaderPairs(pairs) {
  const headers = {};
  for (const pair of pairs) {
    const idx = pair.indexOf(":");
    if (idx !== -1) {
      const name = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      headers[name] = val;
    }
  }
  return headers;
}

function printUsage() {
  console.log(`HTTP Cache-Control & Conditional Request Evaluator (RFC 9111)

Usage:
  node cache_cli.js evaluate [-H "Cache-Control: max-age=60, stale-while-revalidate=30"] [-R "If-None-Match: \\"v1\\""] [--elapsed 75] [--private] [--json]
  node cache_cli.js simulate --timeline 0,30,65,95 [-H "Cache-Control: max-age=60, stale-while-revalidate=30"] [--json]
  node cache_cli.js parse "public, max-age=300, stale-while-revalidate=60"
  node cache_cli.js sample [--file sample-scenarios.json] [--json]
`);
}

function formatEvaluation(name, result) {
  const lines = [
    `Scenario: ${name}`,
    `  Cache Type   : ${result.cacheType}`,
    `  Storable     : ${result.storable}`,
    `  State        : ${result.state}`,
    `  Action       : ${result.action}`,
    `  Lifetime     : ${result.freshnessLifetime}s (${result.freshnessSource})`,
    `  Current Age  : ${result.currentAge}s (remaining: ${result.remainingFreshness}s)`,
    `  Vary Matches : ${result.varyMatches}`,
  ];
  if (result.conditionalStatus !== null) {
    lines.push(`  Conditional  : HTTP ${result.conditionalStatus}`);
  }
  if (result.reasons.length > 0) {
    lines.push(`  Reasons      : ${result.reasons.join("; ")}`);
  }
  return lines.join("\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || "sample";

  if (args.help) {
    printUsage();
    return;
  }

  if (cmd === "parse") {
    const raw = args._.slice(1).join(" ");
    const parsed = parseCacheControl(raw);
    console.log(JSON.stringify(parsed, null, 2));
    return;
  }

  if (cmd === "evaluate") {
    const result = evaluateCache({
      status: args.status ?? 200,
      responseHeaders: parseHeaderPairs(args.headers),
      requestHeaders: parseHeaderPairs(args.reqHeaders),
      sharedCache: args.sharedCache ?? true,
      elapsedSeconds: args.elapsedSeconds ?? 0,
    });
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatEvaluation("CLI Evaluation", result));
    }
    return;
  }

  if (cmd === "simulate") {
    const timeline = (args.timeline && args.timeline.length > 0) ? args.timeline : [0, 30, 60, 75, 120];
    const results = simulateTimeline(
      {
        status: args.status ?? 200,
        responseHeaders: parseHeaderPairs(args.headers),
        requestHeaders: parseHeaderPairs(args.reqHeaders),
        sharedCache: args.sharedCache ?? true,
      },
      timeline
    );
    if (args.json) {
      console.log(JSON.stringify(results, null, 2));
    } else {
      for (const step of results) {
        console.log(
          `t=${String(step.elapsedSeconds).padStart(3)}s | state=${step.state.padEnd(21)} | action=${step.action.padEnd(32)} | age=${step.currentAge}s`
        );
      }
    }
    return;
  }

  if (cmd === "sample") {
    const filePath = args.file
      ? path.resolve(args.file)
      : path.join(__dirname, "sample-scenarios.json");
    const scenarios = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const evaluated = scenarios.map((sc) => ({
      name: sc.name,
      result: evaluateCache(sc.input),
    }));
    if (args.json) {
      console.log(JSON.stringify(evaluated, null, 2));
    } else {
      console.log(evaluated.map((item) => formatEvaluation(item.name, item.result)).join("\n\n"));
    }
    return;
  }

  printUsage();
  process.exitCode = 1;
}

if (require.main === module) {
  main();
}
