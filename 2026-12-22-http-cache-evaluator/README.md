# HTTP Cache-Control & Conditional Request Evaluator (Node.js)

Zero-dependency Node.js library and CLI implementing core **RFC 9111 (HTTP Caching)** rules: directive parsing, shared vs. private storability, freshness lifetime (`s-maxage`, `max-age`, `Expires`), `Age` calculation, `Vary` header matching, `stale-while-revalidate`, and `If-None-Match` / `If-Modified-Since` conditional validation.

## Features

- **Directive Parser**: Case-insensitive `Cache-Control` parser supporting quoted extension values and numeric directives (`max-age`, `s-maxage`, `stale-while-revalidate`, `min-fresh`, `max-stale`).
- **Storability & Freshness Engine**: Distinguishes shared CDN caches from private browser caches (`private`, `s-maxage`, `Authorization` constraints) and computes remaining freshness.
- **Vary & Conditional Validation**: Checks `Vary` request header alignment and evaluates `ETag` (weak/strong) and `Last-Modified` validators (`304 Not Modified` vs `200 OK`).
- **Timeline Simulator**: Simulates cache state transitions across `fresh`, `stale-while-revalidate`, and `stale` windows.

## Project Structure

- `cache_evaluator.js` — Core RFC 9111 parser and evaluation engine
- `cache_cli.js` — CLI for evaluating headers, simulating timelines, and running sample scenarios
- `sample-scenarios.json` — Sample cache evaluation scenarios
- `cache.test.js` — Verification suite using Node's built-in `node:test` runner

## Usage

Run commands inside `2026-12-22-http-cache-evaluator`:

```bash
# Run built-in sample scenarios
node cache_cli.js sample

# Evaluate a response and conditional request
node cache_cli.js evaluate -H "Cache-Control: public, max-age=60, stale-while-revalidate=30" -H "ETag: \"v1\"" -R "If-None-Match: \"v1\"" --elapsed 75

# Simulate cache transitions across timestamps (seconds)
node cache_cli.js simulate --timeline 0,30,60,75,100 -H "Cache-Control: max-age=60, stale-while-revalidate=30"
```

## Run Tests

```bash
node --test cache.test.js
```
