/**
 * The battery integrated in a solar study: `studies batteries get|set|remove`
 * (saved study, v1 Solar / v2 gateway), `battery-studies simulate|optimize
 * --solar-study` and `studies set batteries --file` (local file, app model).
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env, parity } from './parity-helpers.js';
import { runCli, tempHome } from './helpers.js';

const SID = '64f0c0ffee0000000000abcd';
const V1 = `/solar/api/solar-study/${SID}/batteries`;
const V2 = `/api/v2/studies/solar/${SID}/batteries`;
const RESULT = {
  studyId: SID,
  revision: 4,
  battery: { id: 5, name: 'LUNA2000-10', capacityKwh: 10 },
  strategy: 'timeOfUse',
  kpis: { baseline: { annualSavings: 900 }, withBattery: { annualSavings: 1180 } },
  warnings: [],
};

test('studies batteries get: v1 GET /api/solar-study/:id/batteries, v2 GET /studies/solar/:id/batteries', () =>
  parity({
    name: 'study battery get',
    args: ['studies', 'batteries', 'get', SID],
    v1: { [`GET ${V1}`]: RESULT },
    v2: { [`GET ${V2}`]: env(RESULT) },
    expectV1: [{ method: 'GET', path: V1 }],
    expectV2: [{ method: 'GET', path: V2 }],
    check: (o) => assert.equal(o.battery.name, 'LUNA2000-10'),
  }).then(() => undefined));

test('studies batteries set: the flags become the PUT body (battery, modules, cost, strategy, options)', () => {
  const body = {
    batteryId: 5,
    modules: [{ capacityOfModule: 5, quantity: 2 }],
    cost: 4500,
    strategy: 'timeOfUse',
    options: { allowGridCharging: false, dischargeInMidPeriods: true, backupReservePercentage: 20 },
  };
  return parity({
    name: 'study battery set',
    args: [
      'studies', 'batteries', 'set', SID, '--battery-id', '5', '--modules', '5:2', '--cost', '4500', '--strategy', 'timeOfUse',
      '--no-allow-grid-charging', '--discharge-in-mid-periods', '--backup-reserve', '20',
    ],
    v1: { [`PUT ${V1}`]: RESULT },
    v2: { [`PUT ${V2}`]: env(RESULT) },
    expectV1: [{ method: 'PUT', path: V1, body }],
    expectV2: [{ method: 'PUT', path: V2, body }],
    check: (o) => {
      assert.equal(o.revision, 4);
      assert.equal(o.kpis.withBattery.annualSavings, 1180);
    },
  }).then(() => undefined);
});

test('studies batteries set: only the strategy (changes the current battery)', () =>
  parity({
    name: 'study battery set strategy',
    args: ['studies', 'batteries', 'set', SID, '--strategy', 'peakShaving', '--min-contracted-power', '4,6'],
    v1: { [`PUT ${V1}`]: RESULT },
    v2: { [`PUT ${V2}`]: env(RESULT) },
    expectV1: [{ method: 'PUT', path: V1, body: { strategy: 'peakShaving', options: { minContractedPowerKw: 4.6 } } }],
    expectV2: [{ method: 'PUT', path: V2, body: { strategy: 'peakShaving', options: { minContractedPowerKw: 4.6 } } }],
  }).then(() => undefined));

test('studies batteries set: nothing to change, a bad id or a bad strategy fail before any request', async () => {
  const home = tempHome();
  for (const args of [
    ['studies', 'batteries', 'set', SID],
    ['studies', 'batteries', 'set', 'not-an-id', '--battery-id', '5'],
    ['studies', 'batteries', 'set', SID, '--strategy', 'cheap'],
    ['studies', 'batteries', 'set', SID, '--capacity', '10', '--modules', '5:2'],
  ]) {
    const r = await runCli([...args, '--format', 'json'], { HOME: home });
    assert.notEqual(r.code, 0, args.join(' '));
  }
});

test('studies batteries remove: v1 DELETE, v2 DELETE', () =>
  parity({
    name: 'study battery remove',
    args: ['studies', 'batteries', 'remove', SID],
    v1: { [`DELETE ${V1}`]: { ...RESULT, battery: null, strategy: null } },
    v2: { [`DELETE ${V2}`]: env({ ...RESULT, battery: null, strategy: null }) },
    expectV1: [{ method: 'DELETE', path: V1 }],
    expectV2: [{ method: 'DELETE', path: V2 }],
    check: (o) => assert.equal(o.battery, null),
  }).then(() => undefined));

test('battery-studies simulate --solar-study: the solar study is the source', () => {
  const sim = { capacityKwh: 10, selectedStrategy: 'selfConsumption', annualSavingsByStrategy: { selfConsumption: 300 }, summary: { strategies: {} } };
  return parity({
    name: 'simulate solar study',
    args: ['battery-studies', 'simulate', '--solar-study', SID, '--battery-id', '5'],
    v1: { 'POST /solar/api/batteries/simulation': sim },
    v2: { 'POST /api/v2/calculations/battery-simulation': env(sim) },
    expectV1: [{ method: 'POST', path: '/solar/api/batteries/simulation', body: { solarStudyId: SID, battery: { batteryId: 5 } } }],
    expectV2: [{ method: 'POST', path: '/api/v2/calculations/battery-simulation', body: { solarStudyId: SID, battery: { batteryId: 5 } } }],
    check: (o) => assert.equal(o.selectedStrategy, 'selfConsumption'),
  }).then(() => undefined);
});

test('battery-studies optimize --solar-study: the solar study is the source', () => {
  const r = { criterion: 'annualSavings', optimal: { capacity: 10 }, points: [] };
  return parity({
    name: 'optimize solar study',
    args: ['battery-studies', 'optimize', '--solar-study', SID],
    v1: { 'POST /solar/api/batteries/optimization': r },
    v2: { 'POST /api/v2/calculations/battery-optimization': env(r) },
    expectV1: [{ method: 'POST', path: '/solar/api/batteries/optimization', body: { solarStudyId: SID, criterion: 'annualSavings', goal: 'maximize', mode: 'capacity' } }],
    expectV2: [{ method: 'POST', path: '/api/v2/calculations/battery-optimization' }],
  }).then(() => undefined);
});

test('battery-studies simulate: --study and --solar-study go apart', async () => {
  const r = await runCli(['battery-studies', 'simulate', '--study', SID, '--solar-study', SID, '--format', 'json'], { HOME: tempHome() });
  assert.notEqual(r.code, 0);
});

// ─── Local file: `studies set batteries --file` ───

const DIR = mkdtempSync(join(tmpdir(), 'suntropy-study-battery-'));
const BASE = join(DIR, 'base.json');
const STUDY = join(DIR, 'study.json');
before(async () => {
  const r = await runCli(['studies', 'init', '--file', BASE, '--name', 'Bat'], { HOME: tempHome() });
  assert.equal(r.code, 0, r.stderr);
});
const fresh = () => copyFileSync(BASE, STUDY);
const read = () => JSON.parse(readFileSync(STUDY, 'utf-8'));

test('studies set batteries --file --battery-id: writes the app model (activeBatteries + batteriesConfiguration.batteries)', async () => {
  const battery = { batteryId: 5, name: 'LUNA2000-10', capacity: 10, isModular: false, costPerUnit: 4500 };
  await parity({
    name: 'set batteries file',
    args: ['studies', 'set', 'batteries', '--file', STUDY, '--battery-id', '5', '--strategy', 'timeOfUse', '--cost', '4500', '--no-solar-forecast'],
    prepare: fresh,
    v1: { 'GET /solar/solar-battery/5': battery },
    v2: { 'GET /api/v2/inventory/batteries/5': env({ id: 5, name: 'LUNA2000-10', capacity: 10, isModular: false, costPerUnit: 4500 }) },
    expectV1: [{ method: 'GET', path: '/solar/solar-battery/5' }],
    expectV2: [{ method: 'GET', path: '/api/v2/inventory/batteries/5' }],
    check: (o) => {
      assert.equal(o.activeBatteries, true);
      assert.equal(o.battery.capacityKwh, 10);
      assert.match(o.note, /studies batteries set/);
    },
  });
  const s = read();
  assert.equal(s.activeBatteries, true);
  const c = s.batteriesConfiguration;
  assert.equal(c.batteries.batteryId, 5);
  assert.equal(c.batteries.name, 'LUNA2000-10');
  assert.equal(c.capacity, 10);
  assert.deepEqual(c.includedModules, []);
  assert.deepEqual(c.cost, { value: 4500, units: '€' });
  assert.equal(c.strategy, 'timeOfUse');
  assert.equal(c.solarForecast, false);
  assert.equal(c.maxCapacityPercentage, 100);
  assert.equal(c.batteryId, undefined, 'no legacy batteryId');
  assert.equal(c.batteriesNumber, undefined, 'no legacy batteriesNumber');
});

test('studies set batteries --file: modular battery by modules; availableCapacities as text is parsed', async () => {
  const battery = { batteryId: 9, name: 'Modular', isModular: true, availableCapacities: '[5,10,15]' };
  await parity({
    name: 'set batteries modular',
    args: ['studies', 'set', 'batteries', '--file', STUDY, '--battery-id', '9', '--modules', '5:3'],
    prepare: fresh,
    v1: { 'GET /solar/solar-battery/9': battery },
    v2: { 'GET /api/v2/inventory/batteries/9': env({ ...battery, batteryId: undefined, id: 9 }) },
    expectV1: [{ method: 'GET', path: '/solar/solar-battery/9' }],
    expectV2: [{ method: 'GET', path: '/api/v2/inventory/batteries/9' }],
  });
  const c = read().batteriesConfiguration;
  assert.equal(c.capacity, 15);
  assert.deepEqual(c.includedModules, [{ capacityOfModule: 5, quantity: 3 }]);
  assert.deepEqual(c.batteries.availableCapacities, [5, 10, 15]);
});

test('studies set batteries --file: --count, or --enable/--strategy without a battery, fail and leave the file as it was', async () => {
  const srvless = tempHome();
  fresh();
  const before = readFileSync(STUDY, 'utf-8');
  for (const args of [
    ['studies', 'set', 'batteries', '--file', STUDY, '--battery-id', '5', '--count', '2'],
    ['studies', 'set', 'batteries', '--file', STUDY, '--enable'],
    ['studies', 'set', 'batteries', '--file', STUDY, '--strategy', 'timeOfUse'],
  ]) {
    const r = await runCli([...args, '--format', 'json'], { HOME: srvless });
    assert.notEqual(r.code, 0, args.join(' '));
  }
  assert.equal(readFileSync(STUDY, 'utf-8'), before);
});

test('studies set batteries --file --disable: turns it off and keeps the configuration', async () => {
  fresh();
  writeFileSync(STUDY, JSON.stringify({ ...read(), activeBatteries: true, batteriesConfiguration: { batteries: { batteryId: 5, name: 'B' }, capacity: 10 } }));
  const r = await runCli(['studies', 'set', 'batteries', '--file', STUDY, '--disable', '--format', 'json'], { HOME: tempHome() });
  assert.equal(r.code, 0, r.stderr);
  const s = read();
  assert.equal(s.activeBatteries, false);
  assert.equal(s.batteriesConfiguration.capacity, 10);
});
