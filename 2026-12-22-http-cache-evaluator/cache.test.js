"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  evaluateCache,
  matchETag,
  matchVary,
  parseCacheControl,
  simulateTimeline,
} = require("./cache_evaluator");

describe("parseCacheControl", () => {
  it("parses boolean and numeric directives case-insensitively", () => {
    const parsed = parseCacheControl("Public, max-age=120, s-maxage=300, stale-while-revalidate=60");
    assert.deepEqual(parsed, {
      public: true,
      "max-age": 120,
      "s-maxage": 300,
      "stale-while-revalidate": 60,
    });
  });

  it("handles quoted extension values without splitting inside quotes", () => {
    const parsed = parseCacheControl('private, community="UCI, test", max-age=0');
    assert.equal(parsed.private, true);
    assert.equal(parsed.community, "UCI, test");
    assert.equal(parsed["max-age"], 0);
  });
});

describe("matchETag", () => {
  it("supports weak comparison by default and strict comparison when strong=true", () => {
    assert.equal(matchETag('W/"abc"', '"abc"'), true);
    assert.equal(matchETag('W/"abc"', '"abc"', { strong: true }), false);
    assert.equal(matchETag('"abc"', '"abc"', { strong: true }), true);
    assert.equal(matchETag("*", '"anything"'), true);
  });
});

describe("matchVary", () => {
  it("detects matching and mismatched Vary headers", () => {
    const ok = matchVary({ "Accept-Encoding": "br" }, { "accept-encoding": "br" }, "Accept-Encoding");
    assert.equal(ok.matches, true);

    const miss = matchVary({ "Accept-Encoding": "gzip" }, { "Accept-Encoding": "br" }, "Accept-Encoding");
    assert.equal(miss.matches, false);
    assert.deepEqual(miss.mismatchedHeaders, ["accept-encoding"]);

    const star = matchVary({ "Accept-Encoding": "br" }, { "Accept-Encoding": "br" }, "*");
    assert.equal(star.matches, false);
  });
});

describe("evaluateCache", () => {
  it("prioritizes s-maxage over max-age for shared caches only", () => {
    const shared = evaluateCache({
      sharedCache: true,
      elapsedSeconds: 50,
      responseHeaders: { "Cache-Control": "max-age=30, s-maxage=100" },
    });
    assert.equal(shared.state, "fresh");
    assert.equal(shared.freshnessLifetime, 100);
    assert.equal(shared.freshnessSource, "s-maxage");

    const priv = evaluateCache({
      sharedCache: false,
      elapsedSeconds: 50,
      responseHeaders: { "Cache-Control": "max-age=30, s-maxage=100" },
    });
    assert.equal(priv.state, "stale");
    assert.equal(priv.freshnessLifetime, 30);
    assert.equal(priv.freshnessSource, "max-age");
  });

  it("enforces no-store and shared private rules", () => {
    const noStore = evaluateCache({
      responseHeaders: { "Cache-Control": "no-store, max-age=60" },
    });
    assert.equal(noStore.storable, false);
    assert.equal(noStore.state, "non-storable");

    const privOnShared = evaluateCache({
      sharedCache: true,
      responseHeaders: { "Cache-Control": "private, max-age=60" },
    });
    assert.equal(privOnShared.storable, false);
    assert.equal(privOnShared.action, "fetch-origin");
  });

  it("evaluates stale-while-revalidate and must-revalidate correctly", () => {
    const swr = evaluateCache({
      elapsedSeconds: 75,
      responseHeaders: { "Cache-Control": "max-age=60, stale-while-revalidate=30" },
    });
    assert.equal(swr.state, "stale-while-revalidate");
    assert.equal(swr.action, "serve-stale-and-revalidate-async");

    const mustReval = evaluateCache({
      elapsedSeconds: 75,
      responseHeaders: { "Cache-Control": "max-age=60, stale-while-revalidate=30, must-revalidate" },
    });
    assert.equal(mustReval.state, "stale");
    assert.equal(mustReval.action, "revalidate");
  });

  it("evaluates conditional If-None-Match and If-Modified-Since", () => {
    const etagMatch = evaluateCache({
      responseHeaders: { "Cache-Control": "no-cache", ETag: 'W/"v2"' },
      requestHeaders: { "If-None-Match": '"v1", "v2"' },
    });
    assert.equal(etagMatch.state, "revalidation-required");
    assert.equal(etagMatch.conditionalStatus, 304);

    const imsMatch = evaluateCache({
      responseHeaders: {
        "Cache-Control": "no-cache",
        "Last-Modified": "Wed, 21 Oct 2025 07:28:00 GMT",
      },
      requestHeaders: {
        "If-Modified-Since": "Thu, 22 Oct 2025 07:28:00 GMT",
      },
    });
    assert.equal(imsMatch.conditionalStatus, 304);
  });

  it("computes freshness from Expires minus Date when max-age is absent", () => {
    const res = evaluateCache({
      elapsedSeconds: 20,
      responseHeaders: {
        Date: "Wed, 21 Oct 2026 00:00:00 GMT",
        Expires: "Wed, 21 Oct 2026 00:01:00 GMT",
      },
    });
    assert.equal(res.freshnessLifetime, 60);
    assert.equal(res.freshnessSource, "expires");
    assert.equal(res.state, "fresh");
    assert.equal(res.remainingFreshness, 40);
  });

  it("simulates timeline transitions across fresh -> swr -> stale", () => {
    const steps = simulateTimeline(
      { responseHeaders: { "Cache-Control": "max-age=60, stale-while-revalidate=30" } },
      [0, 60, 75, 100]
    );
    assert.deepEqual(
      steps.map((s) => s.state),
      ["fresh", "stale-while-revalidate", "stale-while-revalidate", "stale"]
    );
  });
});
