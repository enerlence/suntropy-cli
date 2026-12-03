import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env, page, parity } from './parity-helpers.js';

const ID = '6b0fe72206c8558e436c3ec8';
const SIMULATION = {
  capacityKwh: 5,
  tariffPeriods: true,
  selectedStrategy: 'timeOfUse',
  annualSavingsByStrategy: { timeOfUse: 180, peakShaving: 150, optimal: 210 },
  summary: {
    selectedStrategy: 'timeOfUse',
    baseline: { gridImportKwh: 4000, gridExportKwh: 0, energyCost: 700 },
    strategies: {
      selfConsumption: { available: false, unavailableReason: 'noProduction' },
      timeOfUse: { available: true, gridImportKwh: 4100, gridExportKwh: 0, chargeFromGridKwh: 1500, dischargeKwh: 1350, equivalentCycles: 270 },
    },
  },
  curves: { gridChargeCurve: { days: [] } },
};

test('battery-studies simulate: v1 /api/batteries/simulation, v2 /calculations/battery-simulation, same summary', () =>
  parity({
    name: 'battery simulate',
    args: ['battery-studies', 'simulate', '--study', ID, '--capacity', '5', '--strategies', 'timeOfUse,peakShaving,optimal'],
    v1: { 'POST /solar/api/batteries/simulation': SIMULATION },
    v2: { 'POST /api/v2/calculations/battery-simulation': env(SIMULATION) },
    expectV1: [
      {
        method: 'POST',
        path: '/solar/api/batteries/simulation',
        body: { studyId: ID, battery: { capacityKwh: 5 }, strategies: ['timeOfUse', 'peakShaving', 'optimal'] },
      },
    ],
    expectV2: [{ method: 'POST', path: '/api/v2/calculations/battery-simulation' }],
    check: (o) => {
      assert.equal(o.selectedStrategy, 'timeOfUse');
      assert.equal(o.annualSavingsByStrategy.timeOfUse, 180);
      assert.deepEqual(o.unavailable, { selfConsumption: 'noProduction' });
      assert.equal(o.selected.chargeFromGridKwh, 1500);
      assert.equal(o.curves, undefined, 'no curves without --full');
    },
  }).then(() => undefined));

test('battery-studies optimize: criterion, goal and mode reach the API; points are summarised', () => {
  const r = { criterion: 'payback', goal: 'maximize', mode: 'capacity', optimal: { capacity: 7.5 }, points: [{ capacity: 2.5 }, { capacity: 5 }], inventory: [], catalog: [{ catalogId: '1' }] };
  return parity({
    name: 'battery optimize',
    args: ['battery-studies', 'optimize', '--study', ID, '--criterion', 'payback'],
    v1: { 'POST /solar/api/batteries/optimization': r },
    v2: { 'POST /api/v2/calculations/battery-optimization': env(r) },
    expectV1: [{ method: 'POST', path: '/solar/api/batteries/optimization', body: { studyId: ID, criterion: 'payback', goal: 'maximize', mode: 'capacity' } }],
    expectV2: [{ method: 'POST', path: '/api/v2/calculations/battery-optimization' }],
    check: (o) => {
      assert.equal(o.optimal.capacity, 7.5);
      assert.equal(o.capacitiesTried, 2);
      assert.equal(o.points, undefined);
    },
  }).then(() => undefined);
});

test('battery-studies list: v1 filters, v2 studies/batteries', () =>
  parity({
    name: 'battery list',
    args: ['battery-studies', 'list', '--limit', '1'],
    v1: { 'POST /solar/battery-study/findWithPaginationAndFilters': [[{ batteryStudyId: ID, name: 'Ana' }], 3, 3] },
    v2: { 'GET /api/v2/studies/batteries': page([{ batteryStudyId: ID, name: 'Ana' }], 3, 1, 0) },
    expectV1: [{ method: 'POST', path: '/solar/battery-study/findWithPaginationAndFilters', query: { limit: '1', offset: '0' } }],
    expectV2: [{ method: 'GET', path: '/api/v2/studies/batteries', query: { limit: '1', offset: '0' } }],
    check: (o) => {
      assert.equal(o.total, 3);
      assert.equal(o.data[0].batteryStudyId, ID);
    },
  }).then(() => undefined));

test('consumption datadis curve --out: v1 Connect REST, v2 /connect/consumption/curve; the curve goes to the file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'datadis-'));
  const out = join(dir, 'consumo.json');
  const curve = {
    supply: { id: 's1' },
    measure: 'consumption',
    days: [{ date: '2025-01-01', unit: 'kWh', valuesList: { '1': 0.3 } }],
    totalKwh: 0.3,
    missingHours: 23,
    from: '2025-01-01',
    to: '2025-01-01',
    notes: [],
  };
  await parity({
    name: 'datadis curve',
    args: ['consumption', 'datadis', 'curve', '--supply', 's1', '--from', '2025-01-01', '--to', '2025-01-01', '--out', out],
    v1: { 'GET /integrations/consumption/curve': curve },
    v2: { 'GET /api/v2/connect/consumption/curve': env(curve) },
    expectV1: [{ method: 'GET', path: '/integrations/consumption/curve', query: { supply: 's1', from: '2025-01-01', measure: 'consumption' } }],
    expectV2: [{ method: 'GET', path: '/api/v2/connect/consumption/curve', query: { supply: 's1' } }],
    check: (o) => {
      assert.equal(o.file, out);
      assert.equal(o.days, 1);
      assert.equal(o.totalKwh, 0.3);
    },
  });
  const file = JSON.parse(readFileSync(out, 'utf-8'));
  assert.deepEqual(file.days, curve.days);
  assert.equal(file.source.origin, 'datadis');
  assert.equal(file.source.supply, 's1');
});

test('battery-studies set-curves: reads the study, sets the curves and saves it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'curves-'));
  const consumption = join(dir, 'consumption.json');
  const production = join(dir, 'pv.json');
  writeFileSync(consumption, JSON.stringify({ days: [{ date: '2025-01-01', valuesList: { '1': 1 } }] }));
  writeFileSync(production, JSON.stringify({ data: { days: [{ date: '2025-01-01', valuesList: { '12': 2 } }] } }));
  const study = { _id: ID, name: 'Ana', hasSolarInstallation: false, clientDetails: {} };
  await parity({
    name: 'set curves',
    args: ['battery-studies', 'set-curves', ID, '--consumption', consumption, '--production', production],
    v1: {
      [`GET /solar/battery-study/findById/${ID}`]: study,
      'POST /solar/battery-study': { idBatteryStudyMetadata: 7, batteryStudyId: ID },
    },
    v2: {
      [`GET /api/v2/studies/batteries/${ID}`]: study,
      [`PUT /api/v2/studies/batteries/${ID}`]: { idBatteryStudyMetadata: 7, batteryStudyId: ID },
    },
    expectV1: [
      { method: 'GET', path: `/solar/battery-study/findById/${ID}` },
      { method: 'POST', path: '/solar/battery-study' },
    ],
    expectV2: [
      { method: 'GET', path: `/api/v2/studies/batteries/${ID}` },
      { method: 'PUT', path: `/api/v2/studies/batteries/${ID}` },
    ],
    check: (o) => {
      assert.equal(o.saved, true);
      assert.equal(o.hasSolarInstallation, true);
      assert.equal(o.consumptionDays, 1);
      assert.equal(o.productionDays, 1);
    },
  });
});

test('battery-studies set-battery: reads the inventory battery and the study, saves the choice', async () => {
  const battery = { batteryId: 5, name: 'LUNA2000-10', capacity: 10, isModular: false, costPerUnit: 4500 };
  const study = { _id: ID, name: 'Ana', clientDetails: {}, batteriesConfiguration: { strategy: 'selfConsumption' } };
  let savedV1: any;
  let savedV2: any;
  await parity({
    name: 'set battery',
    args: ['battery-studies', 'set-battery', ID, '--battery-id', '5', '--strategy', 'timeOfUse'],
    v1: {
      'GET /solar/solar-battery/5': battery,
      [`GET /solar/battery-study/findById/${ID}`]: study,
      'POST /solar/battery-study': (req: any) => ((savedV1 = req.body), { batteryStudyId: ID }),
    },
    v2: {
      'GET /api/v2/inventory/batteries/5': env({ id: 5, name: 'LUNA2000-10', capacity: 10, isModular: false, costPerUnit: 4500 }),
      [`GET /api/v2/studies/batteries/${ID}`]: study,
      [`PUT /api/v2/studies/batteries/${ID}`]: (req: any) => ((savedV2 = req.body), { batteryStudyId: ID }),
    },
    expectV1: [
      { method: 'GET', path: '/solar/solar-battery/5' },
      { method: 'POST', path: '/solar/battery-study' },
    ],
    expectV2: [
      { method: 'GET', path: '/api/v2/inventory/batteries/5' },
      { method: 'PUT', path: `/api/v2/studies/batteries/${ID}` },
    ],
    check: (o) => {
      assert.equal(o.battery.capacityKwh, 10);
      assert.equal(o.strategy, 'timeOfUse');
    },
  });
  for (const body of [savedV1, savedV2]) {
    assert.equal(body.batteriesConfiguration.capacity, 10);
    assert.equal(body.batteriesConfiguration.strategy, 'timeOfUse');
    assert.equal(body.batteriesConfiguration.batteries.name, 'LUNA2000-10');
  }
});

test('consumption plant-curves --fill synthetic: fill and coordinates reach Connect; the summary says what was estimated', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plant-curves-'));
  const PLANT = 'huawei:b5e3b6a9:NE=1';
  const synthetic = { realDays: 0, partialDays: 0, syntheticDays: 2, estimated: [{ from: '2025-01-01', to: '2025-01-02' }], methods: { standard_profile: 2 } };
  const r = {
    plantId: PLANT,
    from: '2025-01-01',
    to: '2025-01-02',
    synthetic: true,
    syntheticNote: 'Hours estimated with the Suntropy model.',
    curves: {
      consumption: { available: true, days: [{ date: '2025-01-01', unit: 'kWh', valuesList: { '1': 1 } }], totalKwh: 40, missingHours: 0, synthetic },
    },
    notes: [],
  };
  const path = `/integrations/monitoring/plants/${encodeURIComponent(PLANT)}/study-curves`;
  const pathV2 = `/api/v2/connect/monitoring/plants/${encodeURIComponent(PLANT)}/study-curves`;
  await parity({
    name: 'plant curves synthetic',
    args: ['consumption', 'plant-curves', PLANT, '--from', '2025-01-01', '--to', '2025-01-02', '--metrics', 'consumption', '--fill', 'synthetic', '--lat', '43.4', '--lon', '-3.87', '--out-dir', dir],
    v1: { [`GET ${path}`]: r },
    v2: { [`GET ${pathV2}`]: env(r) },
    expectV1: [{ method: 'GET', path, query: { fill: 'synthetic', latitude: '43.4', longitude: '-3.87', metrics: 'consumption' } }],
    expectV2: [{ method: 'GET', path: pathV2, query: { fill: 'synthetic', latitude: '43.4', longitude: '-3.87' } }],
    check: (o) => {
      assert.equal(o.synthetic, true);
      assert.match(o.syntheticNote, /Suntropy model/);
      assert.deepEqual(o.curves.consumption.synthetic, synthetic);
      assert.equal(o.curves.consumption.missingHours, 0);
    },
  });
  const file = JSON.parse(readFileSync(join(dir, 'consumption.json'), 'utf-8'));
  assert.deepEqual(file.days, r.curves.consumption.days);
  assert.deepEqual(file.source, { origin: 'monitoring', plantId: PLANT, from: '2025-01-01', to: '2025-01-02', synthetic, note: r.syntheticNote });
});

test('battery-studies set-curves: a curve with estimated hours says so (curveSources goes to the study)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'curves-src-'));
  const consumption = join(dir, 'consumption.json');
  writeFileSync(
    consumption,
    JSON.stringify({
      days: [{ date: '2025-01-01', valuesList: { '1': 1, '2': 2 } }],
      source: { origin: 'monitoring', plantId: 'huawei:x:1', synthetic: { realDays: 0, syntheticDays: 1, estimated: [{ from: '2025-01-01', to: '2025-01-01' }] } },
    }),
  );
  const study = { _id: ID, name: 'Ana', hasSolarInstallation: false, clientDetails: {}, curveSources: { production: { origin: 'monitoring' } } };
  await parity({
    name: 'set curves with source',
    args: ['battery-studies', 'set-curves', ID, '--consumption', consumption, '--no-solar'],
    v1: {
      [`GET /solar/battery-study/findById/${ID}`]: study,
      'POST /solar/battery-study': { idBatteryStudyMetadata: 7, batteryStudyId: ID },
    },
    v2: {
      [`GET /api/v2/studies/batteries/${ID}`]: study,
      [`PUT /api/v2/studies/batteries/${ID}`]: { idBatteryStudyMetadata: 7, batteryStudyId: ID },
    },
    expectV1: [{ method: 'POST', path: '/solar/battery-study' }],
    expectV2: [{ method: 'PUT', path: `/api/v2/studies/batteries/${ID}` }],
    check: (o) => {
      assert.equal(o.saved, true);
      assert.match(o.estimatedHours, /estimated/);
    },
  });
});
