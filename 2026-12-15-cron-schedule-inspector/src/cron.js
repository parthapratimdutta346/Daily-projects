const MACROS = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

const MONTH_ALIASES = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

const DOW_ALIASES = {
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
};

const MONTH_NAMES = [
  '', 'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const DOW_NAMES = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
];

const WEEKDAY_SHORT_TO_NUM = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

const FIELD_SPECS = [
  { name: 'minute', min: 0, max: 59, aliases: null, normalize: (v) => v },
  { name: 'hour', min: 0, max: 23, aliases: null, normalize: (v) => v },
  { name: 'dayOfMonth', min: 1, max: 31, aliases: null, normalize: (v) => v },
  { name: 'month', min: 1, max: 12, aliases: MONTH_ALIASES, normalize: (v) => v },
  { name: 'dayOfWeek', min: 0, max: 7, aliases: DOW_ALIASES, normalize: (v) => (v === 7 ? 0 : v) },
];

/**
 * Parse an integer or named alias token for a cron field.
 */
function parseAtom(token, spec) {
  const upper = token.toUpperCase();
  if (spec.aliases && Object.hasOwn(spec.aliases, upper)) {
    return spec.aliases[upper];
  }
  if (!/^\d+$/.test(token)) {
    throw new Error(`Invalid ${spec.name} value "${token}"`);
  }
  const num = Number(token);
  if (num < spec.min || num > spec.max) {
    throw new Error(
      `Out-of-range ${spec.name} value "${token}" (expected ${spec.min}-${spec.max})`
    );
  }
  return num;
}

/**
 * Parse a single cron field into a sorted Set of matching integers and wildcard flag.
 */
function parseField(raw, spec) {
  if (!raw || typeof raw !== 'string') {
    throw new Error(`Missing ${spec.name} field`);
  }

  const values = new Set();
  const segments = raw.split(',');

  for (const segment of segments) {
    if (!segment) {
      throw new Error(`Empty list item in ${spec.name} field "${raw}"`);
    }

    const slashParts = segment.split('/');
    if (slashParts.length > 2) {
      throw new Error(`Invalid step syntax "${segment}" in ${spec.name}`);
    }

    const [rangePart, stepPart] = slashParts;
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) {
        throw new Error(`Invalid step "${stepPart}" in ${spec.name}`);
      }
      step = Number(stepPart);
      if (step <= 0) {
        throw new Error(`Step must be greater than 0 in ${spec.name} ("${segment}")`);
      }
    }

    let start;
    let end;

    if (rangePart === '*') {
      start = spec.min;
      end = spec.name === 'dayOfWeek' ? 6 : spec.max;
    } else if (rangePart.includes('-')) {
      const dashParts = rangePart.split('-');
      if (dashParts.length !== 2 || !dashParts[0] || !dashParts[1]) {
        throw new Error(`Invalid range "${rangePart}" in ${spec.name}`);
      }
      start = parseAtom(dashParts[0], spec);
      end = parseAtom(dashParts[1], spec);
      // Allow MON-SUN (1-7) by keeping 7 as upper bound during expansion, then normalizing 7 -> 0.
      if (start > end) {
        throw new Error(`Inverted range "${rangePart}" in ${spec.name}`);
      }
    } else {
      start = parseAtom(rangePart, spec);
      end = stepPart !== undefined ? (spec.name === 'dayOfWeek' ? 6 : spec.max) : start;
    }

    for (let val = start; val <= end; val += step) {
      values.add(spec.normalize(val));
    }
  }

  return {
    raw,
    isWildcard: raw.trim() === '*',
    values,
    sorted: Array.from(values).sort((a, b) => a - b),
  };
}

/**
 * Expand macros and validate/parse a 5-field cron expression.
 */
export function parseCron(expression) {
  if (typeof expression !== 'string' || !expression.trim()) {
    throw new Error('Cron expression must be a non-empty string');
  }

  const trimmed = expression.trim();
  const lower = trimmed.toLowerCase();
  const expanded = Object.hasOwn(MACROS, lower) ? MACROS[lower] : trimmed;
  const parts = expanded.split(/\s+/);

  if (parts.length !== 5) {
    throw new Error(
      `Expected 5 cron fields (minute hour day-of-month month day-of-week), got ${parts.length} in "${expression}"`
    );
  }

  const parsed = {};
  FIELD_SPECS.forEach((spec, idx) => {
    parsed[spec.name] = parseField(parts[idx], spec);
  });

  return {
    original: trimmed,
    expanded,
    fields: parsed,
  };
}

/**
 * Check whether a local calendar snapshot matches a parsed cron schedule.
 * Follows standard cron semantics: when both day-of-month and day-of-week are
 * restricted (non-wildcard), either matching satisfies the day condition.
 */
function matchesParts(parsed, parts) {
  const { minute, hour, dayOfMonth, month, dayOfWeek } = parsed.fields;

  if (!minute.values.has(parts.minute)) return false;
  if (!hour.values.has(parts.hour)) return false;
  if (!month.values.has(parts.month)) return false;

  const domMatch = dayOfMonth.values.has(parts.dayOfMonth);
  const dowMatch = dayOfWeek.values.has(parts.dayOfWeek);

  if (!dayOfMonth.isWildcard && !dayOfWeek.isWildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

/**
 * Validate an IANA time zone and build a reusable part extractor.
 */
function createZonedExtractor(timeZone) {
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
  } catch {
    throw new Error(`Invalid time zone "${timeZone}"`);
  }

  return (epochMs) => {
    const parts = formatter.formatToParts(new Date(epochMs));
    const map = {};
    for (const part of parts) {
      if (part.type !== 'literal') {
        map[part.type] = part.value;
      }
    }
    return {
      year: Number(map.year),
      month: Number(map.month),
      dayOfMonth: Number(map.day),
      hour: Number(map.hour),
      minute: Number(map.minute),
      dayOfWeek: WEEKDAY_SHORT_TO_NUM[map.weekday],
      formatted: `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute} (${map.weekday})`,
    };
  };
}

/**
 * Compute the next `count` trigger timestamps for a cron expression.
 */
export function getNextRuns(
  expression,
  { count = 5, from = new Date(), timeZone = 'UTC', maxSearchDays = 1500 } = {}
) {
  if (!Number.isInteger(count) || count < 1 || count > 500) {
    throw new Error('count must be an integer between 1 and 500');
  }

  const fromDate = from instanceof Date ? from : new Date(from);
  if (Number.isNaN(fromDate.getTime())) {
    throw new Error('Invalid starting date');
  }

  const parsed = parseCron(expression);
  const extract = createZonedExtractor(timeZone);

  // Start at the next whole minute strictly after `fromDate`.
  let cursorMs = Math.floor(fromDate.getTime() / 60000) * 60000 + 60000;
  const limitMs = cursorMs + maxSearchDays * 24 * 60 * 60 * 1000;
  const results = [];

  while (results.length < count && cursorMs <= limitMs) {
    const parts = extract(cursorMs);

    // Coarse-skip non-matching months or days safely before midnight boundary.
    const monthOk = parsed.fields.month.values.has(parts.month);
    const domOk = parsed.fields.dayOfMonth.values.has(parts.dayOfMonth);
    const dowOk = parsed.fields.dayOfWeek.values.has(parts.dayOfWeek);
    const dayOk =
      !parsed.fields.dayOfMonth.isWildcard && !parsed.fields.dayOfWeek.isWildcard
        ? domOk || dowOk
        : domOk && dowOk;

    if ((!monthOk || !dayOk) && parts.hour < 22) {
      cursorMs += 60 * 60 * 1000;
      continue;
    }

    if (matchesParts(parsed, parts)) {
      results.push({
        isoUtc: new Date(cursorMs).toISOString(),
        local: parts.formatted,
        timeZone,
        epochMs: cursorMs,
      });
    }

    cursorMs += 60000;
  }

  if (results.length < count) {
    throw new Error(
      `Could not find ${count} matching runs within ${maxSearchDays} days for "${expression}" (check impossible dates like Feb 30)`
    );
  }

  return results;
}

/**
 * Format a numeric list concisely for human descriptions.
 */
function formatValueList(values, labelFn = (v) => String(v)) {
  if (values.length === 1) return labelFn(values[0]);
  if (values.length === 2) return `${labelFn(values[0])} and ${labelFn(values[1])}`;
  return `${values.slice(0, -1).map(labelFn).join(', ')}, and ${labelFn(values[values.length - 1])}`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function describeDayOfWeek(field) {
  if (field.isWildcard) return '';
  const vals = field.sorted;
  if (vals.join(',') === '1,2,3,4,5') return 'Monday through Friday';
  if (vals.join(',') === '0,6') return 'on weekends';
  return `on ${formatValueList(vals, (v) => DOW_NAMES[v])}`;
}

/**
 * Generate a plain-English summary of a 5-field cron expression.
 */
export function describeCron(expression) {
  const parsed = parseCron(expression);
  const { minute, hour, dayOfMonth, month, dayOfWeek } = parsed.fields;

  let timePart;
  if (minute.isWildcard && hour.isWildcard) {
    timePart = 'Every minute';
  } else if (minute.raw.startsWith('*/') && hour.isWildcard) {
    timePart = `Every ${minute.raw.slice(2)} minutes`;
  } else if (minute.sorted.length === 1 && hour.isWildcard) {
    timePart = `At minute ${pad2(minute.sorted[0])} past every hour`;
  } else if (minute.sorted.length === 1 && hour.sorted.length === 1) {
    timePart = `At ${pad2(hour.sorted[0])}:${pad2(minute.sorted[0])}`;
  } else {
    const minDesc = minute.isWildcard
      ? 'every minute'
      : minute.raw.startsWith('*/')
        ? `every ${minute.raw.slice(2)} minutes`
        : `at minute ${formatValueList(minute.sorted, pad2)}`;
    const hourDesc = hour.isWildcard
      ? 'every hour'
      : hour.raw.startsWith('*/')
        ? `every ${hour.raw.slice(2)} hours`
        : `hour ${formatValueList(hour.sorted, pad2)}`;
    timePart = `${minDesc.charAt(0).toUpperCase()}${minDesc.slice(1)} during ${hourDesc}`;
  }

  const clauses = [timePart];

  if (!dayOfMonth.isWildcard && !dayOfWeek.isWildcard) {
    clauses.push(
      `on day ${formatValueList(dayOfMonth.sorted)} of the month or ${describeDayOfWeek(dayOfWeek)}`
    );
  } else {
    if (!dayOfMonth.isWildcard) {
      clauses.push(`on day ${formatValueList(dayOfMonth.sorted)} of the month`);
    }
    if (!dayOfWeek.isWildcard) {
      clauses.push(describeDayOfWeek(dayOfWeek));
    }
  }

  if (!month.isWildcard) {
    clauses.push(`in ${formatValueList(month.sorted, (m) => MONTH_NAMES[m])}`);
  }

  return clauses.join(', ');
}

/**
 * Find timestamps within a lookahead window where 2+ cron jobs trigger together.
 */
export function findCollisions(
  jobs,
  { windowHours = 24, from = new Date(), timeZone = 'UTC' } = {}
) {
  if (!Array.isArray(jobs) || jobs.length < 2) {
    throw new Error('At least 2 jobs are required to check for collisions');
  }
  if (!Number.isFinite(windowHours) || windowHours <= 0 || windowHours > 24 * 31) {
    throw new Error('windowHours must be between 0 and 744 (31 days)');
  }

  const fromDate = from instanceof Date ? from : new Date(from);
  if (Number.isNaN(fromDate.getTime())) {
    throw new Error('Invalid starting date');
  }

  const compiled = jobs.map((job, idx) => {
    if (!job || typeof job.name !== 'string' || !job.name.trim()) {
      throw new Error(`Job at index ${idx} is missing a valid "name"`);
    }
    return {
      name: job.name.trim(),
      parsed: parseCron(job.schedule),
    };
  });

  const extract = createZonedExtractor(timeZone);
  const startMs = Math.floor(fromDate.getTime() / 60000) * 60000 + 60000;
  const endMs = startMs + Math.round(windowHours * 60) * 60000;
  const collisions = [];

  for (let cursorMs = startMs; cursorMs < endMs; cursorMs += 60000) {
    const parts = extract(cursorMs);
    const matched = [];
    for (const job of compiled) {
      if (matchesParts(job.parsed, parts)) {
        matched.push(job.name);
      }
    }
    if (matched.length >= 2) {
      collisions.push({
        isoUtc: new Date(cursorMs).toISOString(),
        local: parts.formatted,
        timeZone,
        jobs: matched,
      });
    }
  }

  return collisions;
}
