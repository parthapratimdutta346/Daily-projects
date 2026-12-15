import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  describeCron,
  findCollisions,
  getNextRuns,
  parseCron,
} from '../src/cron.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

describe('parseCron', () => {
  it('expands standard macros', () => {
    const parsed = parseCron('@daily');
    assert.equal(parsed.expanded, '0 0 * * *');
    assert.deepEqual(parsed.fields.minute.sorted, [0]);
    assert.deepEqual(parsed.fields.hour.sorted, [0]);
  });

  it('supports named months, weekdays, steps, and Sunday=7 normalization', () => {
    const parsed = parseCron('*/15 9-17 * JAN,MAR MON-FRI,7');
    assert.deepEqual(parsed.fields.minute.sorted, [0, 15, 30, 45]);
    assert.deepEqual(parsed.fields.hour.sorted, [9, 10, 11, 12, 13, 14, 15, 16, 17]);
    assert.deepEqual(parsed.fields.month.sorted, [1, 3]);
    assert.deepEqual(parsed.fields.dayOfWeek.sorted, [0, 1, 2, 3, 4, 5]);
  });

  it('rejects invalid expressions and out-of-range fields', () => {
    assert.throws(() => parseCron('* * *'), /Expected 5 cron fields/);
    assert.throws(() => parseCron('60 * * * *'), /Out-of-range minute/);
    assert.throws(() => parseCron('*/0 * * * *'), /greater than 0/);
    assert.throws(() => parseCron('0 10-5 * * *'), /Inverted range/);
    assert.throws(() => parseCron('0 0 1 13 *'), /Out-of-range month/);
  });
});

describe('getNextRuns', () => {
  it('calculates upcoming runs in Asia/Kolkata timezone', () => {
    // 2026-12-15T03:40:00Z == 2026-12-15 09:10 IST (+05:30)
    const runs = getNextRuns('*/15 9-17 * * 1-5', {
      count: 3,
      from: '2026-12-15T03:40:00Z',
      timeZone: 'Asia/Kolkata',
    });

    assert.equal(runs.length, 3);
    assert.equal(runs[0].local, '2026-12-15 09:15 (Tue)');
    assert.equal(runs[1].local, '2026-12-15 09:30 (Tue)');
    assert.equal(runs[2].local, '2026-12-15 09:45 (Tue)');
  });

  it('applies standard cron OR semantics when both day-of-month and day-of-week are restricted', () => {
    // Triggers on the 1st of the month OR on Fridays at 12:00 UTC.
    const runs = getNextRuns('0 12 1 * 5', {
      count: 3,
      from: '2026-12-15T00:00:00Z',
      timeZone: 'UTC',
    });

    assert.equal(runs[0].local, '2026-12-18 12:00 (Fri)');
    assert.equal(runs[1].local, '2026-12-25 12:00 (Fri)');
    assert.equal(runs[2].local, '2027-01-01 12:00 (Fri)');
  });

  it('finds sparse leap-year runs quickly', () => {
    const runs = getNextRuns('0 0 29 2 *', {
      count: 1,
      from: '2026-12-15T00:00:00Z',
      timeZone: 'UTC',
    });

    assert.equal(runs[0].local, '2028-02-29 00:00 (Tue)');
  });

  it('rejects invalid timezones', () => {
    assert.throws(
      () => getNextRuns('* * * * *', { timeZone: 'Mars/Olympus_Mons' }),
      /Invalid time zone/
    );
  });
});

describe('describeCron', () => {
  it('formats common patterns into clear English', () => {
    assert.equal(describeCron('0 9 * * 1-5'), 'At 09:00, Monday through Friday');
    assert.equal(
      describeCron('*/15 * * * *'),
      'Every 15 minutes'
    );
    assert.equal(
      describeCron('0 0 1 JAN,JUL *'),
      'At 00:00, on day 1 of the month, in January and July'
    );
  });
});

describe('findCollisions', () => {
  it('detects simultaneous trigger timestamps across multiple jobs', () => {
    const collisions = findCollisions(
      [
        { name: 'metrics', schedule: '*/30 * * * *' },
        { name: 'hourly', schedule: '@hourly' },
      ],
      {
        windowHours: 3,
        from: '2026-12-15T00:00:00Z',
        timeZone: 'UTC',
      }
    );

    assert.equal(collisions.length, 3);
    assert.equal(collisions[0].local, '2026-12-15 01:00 (Tue)');
    assert.deepEqual(collisions[0].jobs, ['metrics', 'hourly']);
    assert.equal(collisions[1].local, '2026-12-15 02:00 (Tue)');
    assert.equal(collisions[2].local, '2026-12-15 03:00 (Tue)');
  });
});

describe('CLI', () => {
  it('outputs valid JSON for inspect and check-collisions', () => {
    const inspectOut = execFileSync(
      process.execPath,
      [
        'src/cli.js',
        'inspect',
        '0 9 * * 1-5',
        '--count',
        '2',
        '--tz',
        'Asia/Kolkata',
        '--from',
        '2026-12-15T00:00:00Z',
        '--json',
      ],
      { cwd: PROJECT_ROOT, encoding: 'utf8' }
    );
    const parsedInspect = JSON.parse(inspectOut);
    assert.equal(parsedInspect.description, 'At 09:00, Monday through Friday');
    assert.equal(parsedInspect.nextRuns.length, 2);
    assert.equal(parsedInspect.nextRuns[0].local, '2026-12-15 09:00 (Tue)');

    const collisionOut = execFileSync(
      process.execPath,
      [
        'src/cli.js',
        'check-collisions',
        '--file',
        'sample-jobs.json',
        '--hours',
        '12',
        '--tz',
        'Asia/Kolkata',
        '--from',
        '2026-12-15T00:00:00Z',
        '--json',
      ],
      { cwd: PROJECT_ROOT, encoding: 'utf8' }
    );
    const parsedCollisions = JSON.parse(collisionOut);
    assert.ok(parsedCollisions.collisionCount > 0);
  });
});
