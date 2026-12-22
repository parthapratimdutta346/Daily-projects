/**
 * Zero-dependency RFC 9111 HTTP Cache-Control & Conditional Request Evaluator.
 */

const VALID_DIRECTIVES_NUMERIC = new Set([
  "max-age",
  "s-maxage",
  "max-stale",
  "min-fresh",
  "stale-while-revalidate",
  "stale-if-error",
]);

/**
 * Normalize header object keys to lowercase strings.
 * @param {Record<string, string|number|undefined>} headers
 * @returns {Record<string, string>}
 */
function normalizeHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined && v !== null) {
      out[String(k).toLowerCase()] = String(v).trim();
    }
  }
  return out;
}

/**
 * Parse a Cache-Control header string into a structured directive map.
 * @param {string} headerValue
 * @returns {Record<string, string|number|boolean>}
 */
function parseCacheControl(headerValue = "") {
  const directives = {};
  if (!headerValue || !headerValue.trim()) {
    return directives;
  }

  // Split by comma outside quotes
  const tokens = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < headerValue.length; i += 1) {
    const ch = headerValue[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === "," && !inQuotes) {
      tokens.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) {
    tokens.push(current.trim());
  }

  for (const raw of tokens) {
    if (!raw) continue;
    const eqIdx = raw.indexOf("=");
    if (eqIdx === -1) {
      directives[raw.toLowerCase()] = true;
      continue;
    }
    const name = raw.slice(0, eqIdx).trim().toLowerCase();
    let val = raw.slice(eqIdx + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1);
    }
    if (VALID_DIRECTIVES_NUMERIC.has(name)) {
      const parsed = Number.parseInt(val, 10);
      if (!Number.isNaN(parsed) && parsed >= 0 && /^\d+$/.test(val)) {
        directives[name] = parsed;
      } else {
        directives[name] = val;
      }
    } else {
      directives[name] = val === "" ? true : val;
    }
  }
  return directives;
}

/**
 * Parse HTTP date string into epoch seconds, or null if invalid.
 * @param {string|undefined} value
 * @returns {number|null}
 */
function parseHttpDate(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

/**
 * Compare two ETags using RFC 9110 weak or strong comparison.
 * @param {string} a
 * @param {string} b
 * @param {{ strong?: boolean }} [options]
 * @returns {boolean}
 */
function matchETag(a, b, { strong = false } = {}) {
  const left = (a || "").trim();
  const right = (b || "").trim();
  if (!left || !right) return false;
  if (left === "*" || right === "*") return true;

  const leftWeak = left.startsWith("W/");
  const rightWeak = right.startsWith("W/");
  if (strong && (leftWeak || rightWeak)) {
    return false;
  }
  const normLeft = leftWeak ? left.slice(2).trim() : left;
  const normRight = rightWeak ? right.slice(2).trim() : right;
  return normLeft === normRight;
}

/**
 * Check whether an incoming request matches a cached entry's Vary headers.
 * @param {Record<string, string>} requestHeaders
 * @param {Record<string, string>} storedRequestHeaders
 * @param {string|undefined} varyHeader
 * @returns {{ matches: boolean, mismatchedHeaders: string[] }}
 */
function matchVary(requestHeaders, storedRequestHeaders, varyHeader) {
  if (!varyHeader || !varyHeader.trim()) {
    return { matches: true, mismatchedHeaders: [] };
  }
  const fields = varyHeader
    .split(",")
    .map((f) => f.trim().toLowerCase())
    .filter(Boolean);

  if (fields.includes("*")) {
    return { matches: false, mismatchedHeaders: ["*"] };
  }

  const req = normalizeHeaders(requestHeaders);
  const stored = normalizeHeaders(storedRequestHeaders);
  const mismatchedHeaders = [];

  for (const field of fields) {
    if ((req[field] || "") !== (stored[field] || "")) {
      mismatchedHeaders.push(field);
    }
  }
  return {
    matches: mismatchedHeaders.length === 0,
    mismatchedHeaders,
  };
}

/**
 * Evaluate cacheability, freshness, Vary matching, and conditional validation.
 *
 * @param {object} input
 * @param {number} [input.status=200]
 * @param {Record<string, string>} [input.responseHeaders]
 * @param {Record<string, string>} [input.requestHeaders]
 * @param {Record<string, string>} [input.storedRequestHeaders]
 * @param {boolean} [input.sharedCache=true]
 * @param {number} [input.elapsedSeconds=0]
 * @param {number} [input.responseTimeEpoch]
 * @returns {object}
 */
function evaluateCache({
  status = 200,
  responseHeaders = {},
  requestHeaders = {},
  storedRequestHeaders = {},
  sharedCache = true,
  elapsedSeconds = 0,
  responseTimeEpoch = 1700000000,
} = {}) {
  const resH = normalizeHeaders(responseHeaders);
  const reqH = normalizeHeaders(requestHeaders);
  const resCC = parseCacheControl(resH["cache-control"]);
  const reqCC = parseCacheControl(reqH["cache-control"]);
  const reasons = [];

  // 1. Determine storability
  let storable = true;
  if (resCC["no-store"] || reqCC["no-store"]) {
    storable = false;
    reasons.push("no-store directive forbids caching");
  }
  if (sharedCache && resCC.private) {
    storable = false;
    reasons.push("private response cannot be stored by a shared cache");
  }
  if (sharedCache && reqH.authorization && !resCC.public && resCC["s-maxage"] === undefined && !resCC["must-revalidate"]) {
    storable = false;
    reasons.push("Authorization request requires public, s-maxage, or must-revalidate for shared cache");
  }

  const cacheableByDefaultStatuses = new Set([200, 203, 204, 206, 300, 301, 404, 405, 410, 414, 501]);
  const hasExplicitFreshness =
    resCC["max-age"] !== undefined ||
    resCC["s-maxage"] !== undefined ||
    resH.expires !== undefined ||
    Boolean(resCC.public);
  if (!cacheableByDefaultStatuses.has(status) && !hasExplicitFreshness) {
    storable = false;
    reasons.push(`HTTP ${status} is not heuristically cacheable without explicit freshness`);
  }

  // 2. Compute freshness lifetime
  let freshnessLifetime = 0;
  let freshnessSource = "none";
  if (sharedCache && typeof resCC["s-maxage"] === "number") {
    freshnessLifetime = resCC["s-maxage"];
    freshnessSource = "s-maxage";
  } else if (typeof resCC["max-age"] === "number") {
    freshnessLifetime = resCC["max-age"];
    freshnessSource = "max-age";
  } else if (resH.expires) {
    const expiresEpoch = parseHttpDate(resH.expires);
    const dateEpoch = parseHttpDate(resH.date) ?? responseTimeEpoch;
    if (expiresEpoch !== null) {
      freshnessLifetime = Math.max(0, expiresEpoch - dateEpoch);
      freshnessSource = "expires";
    }
  }

  const initialAge = /^\d+$/.test(resH.age || "") ? Number.parseInt(resH.age, 10) : 0;
  const currentAge = initialAge + Math.max(0, elapsedSeconds);
  const remainingFreshness = freshnessLifetime - currentAge;

  // 3. Vary matching
  const varyResult = matchVary(reqH, storedRequestHeaders, resH.vary);
  if (!varyResult.matches) {
    reasons.push(`Vary mismatch on: ${varyResult.mismatchedHeaders.join(", ")}`);
  }

  // 4. Conditional request evaluation (If-None-Match / If-Modified-Since)
  let conditionalStatus = null;
  if (reqH["if-none-match"] && resH.etag) {
    const candidates = reqH["if-none-match"].split(",").map((s) => s.trim());
    const matched = candidates.some((tag) => matchETag(tag, resH.etag, { strong: false }));
    conditionalStatus = matched ? 304 : 200;
  } else if (reqH["if-modified-since"] && resH["last-modified"]) {
    const ims = parseHttpDate(reqH["if-modified-since"]);
    const lm = parseHttpDate(resH["last-modified"]);
    if (ims !== null && lm !== null) {
      conditionalStatus = lm <= ims ? 304 : 200;
    }
  }

  // 5. Determine overall state & decision
  let state = "fresh";
  let action = "serve-cached";

  if (!storable) {
    state = "non-storable";
    action = "fetch-origin";
  } else if (!varyResult.matches) {
    state = "vary-miss";
    action = reqCC["only-if-cached"] ? "return-504" : "fetch-origin";
  } else if (resCC["no-cache"] || reqCC["no-cache"] || reqCC["max-age"] === 0) {
    state = "revalidation-required";
    action = "revalidate";
    reasons.push("no-cache or request max-age=0 requires origin revalidation");
  } else {
    let effectiveRemaining = remainingFreshness;
    if (typeof reqCC["min-fresh"] === "number") {
      effectiveRemaining -= reqCC["min-fresh"];
      if (effectiveRemaining <= 0) {
        reasons.push(`min-fresh=${reqCC["min-fresh"]}s not satisfied`);
      }
    }
    if (typeof reqCC["max-age"] === "number" && currentAge >= reqCC["max-age"]) {
      effectiveRemaining = Math.min(effectiveRemaining, reqCC["max-age"] - currentAge);
      reasons.push(`request max-age=${reqCC["max-age"]}s exceeded`);
    }

    if (effectiveRemaining > 0) {
      state = "fresh";
      action = "serve-cached";
    } else {
      const staleBy = Math.abs(remainingFreshness);
      const swrWindow = typeof resCC["stale-while-revalidate"] === "number" ? resCC["stale-while-revalidate"] : 0;
      const clientMaxStale = reqCC["max-stale"];
      const canServeStaleByClient =
        !resCC["must-revalidate"] &&
        !(sharedCache && resCC["proxy-revalidate"]) &&
        (clientMaxStale === true || (typeof clientMaxStale === "number" && staleBy <= clientMaxStale));

      if (swrWindow > 0 && staleBy <= swrWindow && !resCC["must-revalidate"]) {
        state = "stale-while-revalidate";
        action = "serve-stale-and-revalidate-async";
        reasons.push(`stale by ${staleBy}s within stale-while-revalidate=${swrWindow}s`);
      } else if (canServeStaleByClient) {
        state = "stale-accepted";
        action = "serve-cached";
        reasons.push(`stale by ${staleBy}s accepted by client max-stale`);
      } else {
        state = "stale";
        action = reqCC["only-if-cached"] ? "return-504" : "revalidate";
        reasons.push(`stale by ${staleBy}s (lifetime ${freshnessLifetime}s, age ${currentAge}s)`);
      }
    }
  }

  return {
    cacheType: sharedCache ? "shared" : "private",
    storable,
    state,
    action,
    freshnessLifetime,
    freshnessSource,
    currentAge,
    remainingFreshness,
    varyMatches: varyResult.matches,
    mismatchedVaryHeaders: varyResult.mismatchedHeaders,
    conditionalStatus,
    responseDirectives: resCC,
    requestDirectives: reqCC,
    reasons,
  };
}

/**
 * Simulate cache behavior across multiple elapsed timestamps.
 * @param {object} baseInput
 * @param {number[]} timelineSeconds
 * @returns {Array<object>}
 */
function simulateTimeline(baseInput, timelineSeconds) {
  return timelineSeconds.map((elapsed) => ({
    elapsedSeconds: elapsed,
    ...evaluateCache({ ...baseInput, elapsedSeconds: elapsed }),
  }));
}

module.exports = {
  evaluateCache,
  matchETag,
  matchVary,
  normalizeHeaders,
  parseCacheControl,
  parseHttpDate,
  simulateTimeline,
};
