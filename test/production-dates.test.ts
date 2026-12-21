/**
 * Production for the year and dates of the consumption (ticket 71891, Rekarte).
 * A study with 2025 consumption recalculated in 2026 got 2026 production (366 days, with a
 * 2026-02-29 that does not exist): no day matched the consumption, all production became
 * excess and the saving was 0 €.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env, parity } from './parity-helpers.js';
import { runCli, tempHome } from './helpers.js';
import {
  alignProductionToConsumption,
  curveDateRange,
  dateMismatchWarning,
  productionRequestDates,
} from '../src/commands/studies/production-dates.js';

/** One day per date from `start` to `end` (inclusive), dates as YYYY-MM-DD. */
function days(start: string, end: string, values: (date: string) => Record<string, number> = () => ({ '12': 1 })) {
  const out: { date: string; valuesList: Record<string, number> }[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    out.push({ date, valuesList: values(date) });
  }
  return out;
}

/** What the backend returned for Rekarte: 2026 production with an impossible 2026-02-29. */
function buggyProduction2026() {
  const list = days('2026-01-01', '2026-12-31', (d) => ({ '12': Number(d.slice(5, 7)) }));
  const at = list.findIndex((d) => d.date === '2026-03-01');
  list.splice(at, 0, { date: '2026-02-29', valuesList: { '12': 2 } });
  return list;
}

const consumption2025 = { days: days('2025-01-01', '2025-12-31', () => ({ '12': 2 })) };
const IN_2026 = new Date('2026-12-21T10:00:00Z');

// ─── Pure functions ───

test('productionRequestDates: year and range of a 2025 consumption, also when run in 2026', () => {
  assert.deepEqual(productionRequestDates(consumption2025, IN_2026), {
    year: 2025,
    startDate: '2025-01-01',
    endDate: '2025-12-31',
  });
});

test('productionRequestDates: without consumption, the year before the current one (frontend parity)', () => {
  assert.deepEqual(productionRequestDates(undefined, IN_2026), { year: 2025 });
  assert.deepEqual(productionRequestDates({ days: [] }, IN_2026), { year: 2025 });
});

test('productionRequestDates: partial and unsorted consumption, ISO dates with time', () => {
  const c = { days: [{ date: '2024-09-01T00:00:00.000Z' }, { date: '2024-03-15T00:00:00.000Z' }, { date: '2025-02-28T00:00:00.000Z' }] };
  assert.deepEqual(productionRequestDates(c, IN_2026), { year: 2024, startDate: '2024-03-15', endDate: '2025-02-28' });
});

test('alignProductionToConsumption: 2026 curve with 29-feb → exactly the 365 dates of 2025', () => {
  const aligned = alignProductionToConsumption(buggyProduction2026(), consumption2025);
  assert.equal(aligned.length, 365);
  assert.deepEqual(aligned.map((d) => d.date), consumption2025.days.map((d) => d.date));
  assert.ok(!aligned.some((d) => d.date.endsWith('-02-29')));
  // Values follow month and day: March production stays in March.
  assert.deepEqual(aligned.find((d) => d.date === '2025-03-10')!.valuesList, { '12': 3 });
});

test('alignProductionToConsumption: leap-year consumption takes 28-feb production for a missing 29-feb', () => {
  const consumption2024 = { days: days('2024-02-27', '2024-03-01') };
  const production = days('2023-02-27', '2023-03-01', (d) => ({ '12': Number(d.slice(8, 10)) }));
  const aligned = alignProductionToConsumption(production, consumption2024);
  assert.deepEqual(aligned.map((d) => [d.date, d.valuesList!['12']]), [
    ['2024-02-27', 27],
    ['2024-02-28', 28],
    ['2024-02-29', 28],
    ['2024-03-01', 1],
  ]);
  // Copies: the 29-feb day does not share its values with 28-feb.
  assert.notEqual(aligned[1].valuesList, aligned[2].valuesList);
});

test('alignProductionToConsumption: drops null days the backend range adaptation can leave; no consumption keeps the curve', () => {
  const production = [null, ...days('2025-01-01', '2025-01-03')];
  assert.equal(alignProductionToConsumption(production, { days: days('2025-01-01', '2025-01-03') }).length, 3);
  assert.equal(alignProductionToConsumption(production, undefined).length, 3);
});

test('dateMismatchWarning: warns when dates differ, silent when they match', () => {
  const w = dateMismatchWarning(consumption2025, { days: buggyProduction2026() }, 'Production of surface 0');
  assert.match(w!, /2026-01-01\.\.2026-12-31 \(366 days\)/);
  assert.match(w!, /2025-01-01\.\.2025-12-31 \(365 days\)/);
  assert.match(w!, /only 0 dates match/);
  assert.equal(dateMismatchWarning(consumption2025, { days: days('2025-01-01', '2025-12-31') }, 'x'), null);
  assert.deepEqual(curveDateRange({ days: [] }), null);
});

// ─── Commands (v1 and v2) ───

const DIR = mkdtempSync(join(tmpdir(), 'suntropy-prod-dates-'));
const BASE = join(DIR, 'base.json');
const STUDY = join(DIR, 'study.json');

before(async () => {
  const r = await runCli(['studies', 'init', '--file', BASE, '--name', 'Rekarte'], { HOME: tempHome() });
  assert.equal(r.code, 0, r.stderr);
});

const writeStudy = (patch: Record<string, unknown>) => () =>
  writeFileSync(STUDY, JSON.stringify({ ...JSON.parse(readFileSync(BASE, 'utf-8')), ...patch }));

test('studies calculate production --all-surfaces: asks for the consumption year and range and stores its exact dates', async () => {
  const bodies: any[] = [];
  const production = (req: any) => (bodies.push(req.body), { identifier: 'PVGIS', days: buggyProduction2026() });
  const saved: any[] = [];
  let runs = 0;
  await parity({
    name: 'calculate production with 2025 consumption',
    args: ['studies', 'calculate', 'production', '--file', STUDY, '--all-surfaces'],
    prepare: () => {
      // Keep the study the v1 run left before the v2 run writes a fresh one.
      if (runs++ > 0) saved.push(JSON.parse(readFileSync(STUDY, 'utf-8')));
      writeStudy({
        market: 'es',
        consumption: consumption2025,
        surfaces: [
          { name: 'A', center: { lat: 43.3, lng: -2.0 }, installedPower: 3000, inclination: 30, orientation: 180 },
          { name: 'B', center: { lat: 43.3, lng: -2.0 }, installedPower: 2000, inclination: 15, orientation: 90 },
        ],
      })();
    },
    v1: { 'POST /solar/solar-study/calculateProduction': production },
    v2: { 'POST /api/v2/calculations/solar-production': (req: any) => env(production(req)) },
    expectV1: [{ method: 'POST', path: '/solar/solar-study/calculateProduction' }],
    expectV2: [{ method: 'POST', path: '/api/v2/calculations/solar-production' }],
  });
  saved.push(JSON.parse(readFileSync(STUDY, 'utf-8')));
  assert.equal(bodies.length, 4, 'two surfaces × v1 and v2');
  for (const body of bodies) {
    assert.equal(body.year, 2025);
    assert.equal(body.startDate, '2025-01-01');
    assert.equal(body.endDate, '2025-12-31');
    assert.equal(body.market, 'es');
  }
  for (const study of saved) {
    for (const surface of study.surfaces) {
      const dates = surface.production.days.map((d: any) => d.date);
      assert.equal(dates.length, 365);
      assert.deepEqual(dates, consumption2025.days.map((d) => d.date));
    }
  }
});

test('studies calculate production without consumption: the year before the current one', async () => {
  const bodies: any[] = [];
  const production = (req: any) => (bodies.push(req.body), { days: days('2025-01-01', '2025-01-02') });
  await parity({
    name: 'calculate production without consumption',
    args: ['studies', 'calculate', 'production', '--file', STUDY, '--surface-index', '0'],
    prepare: writeStudy({ surfaces: [{ center: { lat: 40, lng: -3 }, installedPower: 1000 }] }),
    v1: { 'POST /solar/solar-study/calculateProduction': production },
    v2: { 'POST /api/v2/calculations/solar-production': (req: any) => env(production(req)) },
    expectV1: [{ method: 'POST', path: '/solar/solar-study/calculateProduction' }],
    expectV2: [{ method: 'POST', path: '/api/v2/calculations/solar-production' }],
  });
  for (const body of bodies) {
    assert.equal(body.year, new Date().getFullYear() - 1);
    assert.equal(body.startDate, undefined);
    assert.equal(body.endDate, undefined);
  }
});

test('studies calculate-results: warns when production and consumption do not share dates', async () => {
  const r = await parity({
    name: 'calculate-results with 2026 production on 2025 consumption',
    args: ['studies', 'calculate-results', '--file', STUDY],
    prepare: writeStudy({
      consumption: consumption2025,
      energyPrices: { p1: 0.2, p2: 0.15, p3: 0.1 },
      surfaces: [{ production: { days: buggyProduction2026() } }],
    }),
    v1: {},
    v2: {},
    expectV1: [],
    expectV2: [],
    check: (o) => {
      assert.equal(o.warnings.length, 1);
      assert.match(o.warnings[0], /^Production of surface 0 covers 2026-01-01\.\.2026-12-31/);
    },
  });
  assert.match(r.v1.stderr, /"warning":"Production of surface 0/);
});
