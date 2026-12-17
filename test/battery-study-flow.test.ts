/**
 * The whole battery study from the CLI, without writing JSON by hand nor using solar study commands:
 * create (client + curves) → set-tariff → set-prices → set-battery → get --summary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env, parity } from './parity-helpers.js';
import { runCli, tempHome, profileWith } from './helpers.js';

const ID = '6b0fe72206c8558e436c3ec8';
const TARIFFS = [
  { idTarifaATR: 13, nombre: '2.0TD', pais: 'es', periods: 3, active: true },
  { idTarifaATR: 14, nombre: '3.0TD', pais: 'es', periods: 6, active: true },
];
const ZONES = [
  { idZona: 1, nombre: 'Peninsula', pais: 'es' },
  { idZona: 2, nombre: 'Canarias', pais: 'es' },
];
const REF_V1 = { 'GET /periods/tarifas-atr': TARIFFS, 'GET /periods/zonas': ZONES };
const REF_V2 = { 'GET /api/v2/reference/tariffs': env(TARIFFS), 'GET /api/v2/reference/zones': env(ZONES) };

function curveFiles() {
  const dir = mkdtempSync(join(tmpdir(), 'battery-flow-'));
  const consumption = join(dir, 'consumption.json');
  const production = join(dir, 'pv_yield.json');
  writeFileSync(
    consumption,
    JSON.stringify({ days: [{ date: '2025-01-01', valuesList: { '1': 1, '2': 2 } }], source: { origin: 'monitoring', plantId: 'fronius:1' } }),
  );
  writeFileSync(production, JSON.stringify({ days: [{ date: '2025-01-01', valuesList: { '12': 3 } }], source: { origin: 'monitoring', plantId: 'fronius:1' } }));
  return { dir, consumption, production };
}

/** A save route that keeps the body it got. */
function saving(into: any[]) {
  return (req: any) => {
    into.push(req.body);
    return { idBatteryStudyMetadata: 7, batteryStudyId: ID };
  };
}

test('battery-studies create from flags: client, curves and the defaults of the app, no JSON by hand', async () => {
  const { consumption, production } = curveFiles();
  const bodies: any[] = [];
  await parity({
    name: 'create from flags',
    args: ['battery-studies', 'create', '--client-name', 'Ana Pérez', '--tax-id', '12345678Z', '--consumption', consumption, '--production', production],
    v1: { 'POST /solar/battery-study': saving(bodies) },
    v2: { 'POST /api/v2/studies/batteries': (req: any) => (bodies.push(req.body), env({ idBatteryStudyMetadata: 7, batteryStudyId: ID })) },
    expectV1: [{ method: 'POST', path: '/solar/battery-study', query: { creditAmount: '-1' } }],
    expectV2: [{ method: 'POST', path: '/api/v2/studies/batteries' }],
    check: (o) => {
      assert.equal(o.batteryStudyId, ID);
      assert.equal(o.clientName, 'Ana Pérez');
      assert.match(o.name, /^Estudio para Ana Pérez \d{4}-\d{2}-\d{2}$/);
      assert.equal(o.consumptionDays, 1);
      assert.equal(o.productionDays, 1);
      assert.ok(o.missing.some((m: string) => /access tariff/.test(m)), 'says the tariff is missing');
    },
  });
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.equal(body.studyMode, 'battery');
    assert.equal(body.clientDetails.identifier, 'Ana Pérez');
    assert.equal(body.clientDetails.dniOrCif, '12345678Z');
    assert.equal(body.hasSolarInstallation, true);
    assert.equal(body.consumptionIntroductionMode, 'upload');
    assert.deepEqual(body.uploadedProductionCurve.productionFileCurve.days, [{ date: '2025-01-01', valuesList: { '12': 3 } }]);
    assert.equal(body.economicResults.excessesCompensationMode, 'gridSelling');
    assert.equal(body.economicResults.excessesBuyPrice, 50);
    assert.equal(body.curveSources.consumption.origin, 'monitoring');
    assert.equal(body.market, 'es');
  }
});

test('battery-studies create without PV: noInjection; asks for --production or --no-solar', async () => {
  const { consumption } = curveFiles();
  const bodies: any[] = [];
  await parity({
    name: 'create no solar',
    args: ['battery-studies', 'create', '--client-name', 'Bar Luis', '--consumption', consumption, '--no-solar'],
    v1: { 'POST /solar/battery-study': saving(bodies) },
    v2: { 'POST /api/v2/studies/batteries': (req: any) => (bodies.push(req.body), env({ batteryStudyId: ID })) },
    expectV1: [{ method: 'POST', path: '/solar/battery-study' }],
    expectV2: [{ method: 'POST', path: '/api/v2/studies/batteries' }],
    normalize: (o) => ({ ...o, idBatteryStudyMetadata: undefined }),
  });
  for (const body of bodies) {
    assert.equal(body.hasSolarInstallation, false);
    assert.equal(body.economicResults.excessesCompensationMode, 'noInjection');
  }
  await parity({
    name: 'create without saying PV',
    args: ['battery-studies', 'create', '--client-name', 'Bar Luis', '--consumption', consumption],
    v1: {},
    v2: {},
    expectV1: [],
    expectV2: [],
    code: 1,
  });
});

test('battery-studies set-tariff: tariff and zone by name, as the app keeps them; drops prices of periods it lacks', async () => {
  const study = {
    _id: ID,
    hasSolarInstallation: true,
    consumption: { days: [{ date: '2025-01-01', valuesList: { '1': 1 } }] },
    uploadedProductionCurve: { productionFileCurve: { days: [{ date: '2025-01-01', valuesList: { '12': 1 } }] } },
    energyPrices: { units: '€/kWh', p1: 0.2, p2: 0.15, p3: 0.1, p4: 0.09 },
    batteriesEnergyBalance: { old: true },
  };
  const bodies: any[] = [];
  await parity({
    name: 'set tariff',
    args: ['battery-studies', 'set-tariff', ID, '--tariff', '2.0td', '--zone', 'península', '--contracted', '{"p1":5.75,"p2":5.75}'],
    v1: { [`GET /solar/battery-study/findById/${ID}`]: study, ...REF_V1, 'POST /solar/battery-study': saving(bodies) },
    v2: { [`GET /api/v2/studies/batteries/${ID}`]: study, ...REF_V2, [`PUT /api/v2/studies/batteries/${ID}`]: saving(bodies) },
    expectV1: [
      { method: 'GET', path: '/periods/tarifas-atr', query: { pais: 'es' } },
      { method: 'GET', path: '/periods/zonas' },
      { method: 'POST', path: '/solar/battery-study' },
    ],
    expectV2: [
      { method: 'GET', path: '/api/v2/reference/tariffs' },
      { method: 'GET', path: '/api/v2/reference/zones' },
      { method: 'PUT', path: `/api/v2/studies/batteries/${ID}` },
    ],
    check: (o) => {
      assert.deepEqual(o.atrTariff, { idTarifaATR: 13, nombre: '2.0TD', periods: { energy: 3, power: 2 } });
      assert.deepEqual(o.geographicalZone, { idZona: 1, nombre: 'Peninsula' });
      assert.equal(o.missing, undefined, 'tariff, zone and energy prices are there');
      assert.deepEqual(o.forPeakShaving, ['power prices p1,p2 (set-prices --power)']);
    },
  });
  for (const body of bodies) {
    assert.equal(body.atrTariff.idTarifaATR, 13);
    assert.equal(body.geographicalZone.idZona, 1);
    assert.equal(body.instalationPhaseNumber, 'single_phase');
    assert.deepEqual(body.contractedPower, { p1: 5.75, p2: 5.75 });
    assert.equal(body.energyPrices.p4, undefined, 'p4 does not exist in 2.0TD');
    assert.equal(body.batteriesEnergyBalance, undefined, 'results are recalculated');
  }
});

test('battery-studies set-tariff: an unknown tariff lists the available ones', async () => {
  const r = await parity({
    name: 'set tariff unknown',
    args: ['battery-studies', 'set-tariff', ID, '--tariff', '9.9TD'],
    v1: { [`GET /solar/battery-study/findById/${ID}`]: { _id: ID }, ...REF_V1 },
    v2: { [`GET /api/v2/studies/batteries/${ID}`]: { _id: ID }, ...REF_V2 },
    expectV1: [{ method: 'GET', path: '/periods/tarifas-atr' }],
    expectV2: [{ method: 'GET', path: '/api/v2/reference/tariffs' }],
    code: 1,
  });
  assert.match(r.v1.stderr, /13=2\.0TD, 14=3\.0TD/);
});

test('battery-studies set-prices: energy, power and the surplus price in the fields the engine reads', async () => {
  const study = { _id: ID, hasSolarInstallation: true, atrTariff: TARIFFS[1], geographicalZone: ZONES[0], economicResults: { margen: 10 } };
  const bodies: any[] = [];
  await parity({
    name: 'set prices',
    args: [
      'battery-studies', 'set-prices', ID,
      '--energy', '{"p1":0.2,"p2":0.18,"p3":0.15,"p4":0.13,"p5":0.12,"p6":0.1}',
      '--power', '{"p1":0.07,"p2":0.04}',
      '--excesses-price', '60', '--excesses-mode', 'gridSelling', '--taxes', '21',
    ],
    v1: { [`GET /solar/battery-study/findById/${ID}`]: study, 'POST /solar/battery-study': saving(bodies) },
    v2: { [`GET /api/v2/studies/batteries/${ID}`]: study, [`PUT /api/v2/studies/batteries/${ID}`]: saving(bodies) },
    expectV1: [{ method: 'POST', path: '/solar/battery-study' }],
    expectV2: [{ method: 'PUT', path: `/api/v2/studies/batteries/${ID}` }],
    check: (o) => {
      assert.deepEqual(o.excesses, { mode: 'gridSelling', priceEurMWh: 60 });
      assert.equal(o.taxes, 21);
    },
  });
  for (const body of bodies) {
    assert.equal(body.energyPrices.p6, 0.1);
    assert.equal(body.powerPrices.p2, 0.04);
    assert.equal(body.economicResults.excessesBuyPrice, 60);
    assert.equal(body.economicResults.margen, 10, 'the rest of economicResults is kept');
    assert.equal(body.clientDetails.includeTaxes, true);
    assert.equal(body.clientDetails.taxesPercentage, 21);
  }
});

test('battery-studies set-prices: refuses €/MWh energy prices, periods the tariff lacks and €/kWh surplus prices', async () => {
  const study = { _id: ID, atrTariff: TARIFFS[0] };
  const routes1 = { [`GET /solar/battery-study/findById/${ID}`]: study };
  const routes2 = { [`GET /api/v2/studies/batteries/${ID}`]: study };
  for (const args of [
    ['--energy', '{"p1":150}'],
    ['--energy', '{"p1":0.2,"p4":0.1}'],
    ['--excesses-price', '0.06'],
  ]) {
    const r = await parity({ name: `set prices ${args.join(' ')}`, args: ['battery-studies', 'set-prices', ID, ...args], v1: routes1, v2: routes2, expectV1: [], expectV2: [], code: 1 });
    assert.match(r.v1.stderr, /€\/MWh|€\/kWh|periods/);
    assert.ok(!r.v1.requests.some((q) => q.method !== 'GET'), 'nothing saved');
  }
});

test('battery-studies set-client: name, NIF and the study title as the app writes it', async () => {
  const study = { _id: ID, name: 'Estudio de baterías 2026-12-17', creationTimestamp: '2026-12-17', clientDetails: { email: 'a@b.c' } };
  const bodies: any[] = [];
  await parity({
    name: 'set client',
    args: ['battery-studies', 'set-client', ID, '--client-name', 'Talleres Ruiz', '--tax-id', 'B12345678'],
    v1: { [`GET /solar/battery-study/findById/${ID}`]: study, 'POST /solar/battery-study': saving(bodies) },
    v2: { [`GET /api/v2/studies/batteries/${ID}`]: study, [`PUT /api/v2/studies/batteries/${ID}`]: saving(bodies) },
    expectV1: [{ method: 'POST', path: '/solar/battery-study' }],
    expectV2: [{ method: 'PUT', path: `/api/v2/studies/batteries/${ID}` }],
    check: (o) => assert.equal(o.name, 'Estudio para Talleres Ruiz 2026-12-17'),
  });
  for (const body of bodies) {
    assert.deepEqual(body.clientDetails, { email: 'a@b.c', identifier: 'Talleres Ruiz', dniOrCif: 'B12345678' });
  }
});

test('battery-studies set-curves: an imported consumption curve leaves the app on "import curve", not "by period"', async () => {
  const { consumption } = curveFiles();
  const study = { _id: ID, hasSolarInstallation: false, consumptionIntroductionMode: 'periods' };
  const bodies: any[] = [];
  await parity({
    name: 'set curves mode',
    args: ['battery-studies', 'set-curves', ID, '--consumption', consumption],
    v1: { [`GET /solar/battery-study/findById/${ID}`]: study, 'POST /solar/battery-study': saving(bodies) },
    v2: { [`GET /api/v2/studies/batteries/${ID}`]: study, [`PUT /api/v2/studies/batteries/${ID}`]: saving(bodies) },
    expectV1: [{ method: 'POST', path: '/solar/battery-study' }],
    expectV2: [{ method: 'PUT', path: `/api/v2/studies/batteries/${ID}` }],
  });
  for (const body of bodies) assert.equal(body.consumptionIntroductionMode, 'upload');
});

test('battery-studies set-battery --cost and get --summary: complete only with battery, capacity and strategy', async () => {
  const battery = { batteryId: 5, name: 'SigenStor 10', capacity: 10, isModular: false };
  const base = {
    _id: ID,
    name: 'Estudio para Ana',
    clientDetails: { identifier: 'Ana' },
    hasSolarInstallation: false,
    consumption: { days: [{ date: '2025-01-01', valuesList: { '1': 1 } }] },
    atrTariff: TARIFFS[0],
    geographicalZone: ZONES[0],
    energyPrices: { p1: 0.2, p2: 0.15, p3: 0.1 },
    powerPrices: { p1: 0.07, p2: 0.004 },
    contractedPower: { p1: 5, p2: 5 },
  };
  const bodies: any[] = [];
  await parity({
    name: 'set battery cost',
    args: ['battery-studies', 'set-battery', ID, '--battery-id', '5', '--strategy', 'timeOfUse', '--cost', '6200'],
    v1: { 'GET /solar/solar-battery/5': battery, [`GET /solar/battery-study/findById/${ID}`]: base, 'POST /solar/battery-study': saving(bodies) },
    v2: {
      'GET /api/v2/inventory/batteries/5': env({ id: 5, name: 'SigenStor 10', capacity: 10, isModular: false }),
      [`GET /api/v2/studies/batteries/${ID}`]: base,
      [`PUT /api/v2/studies/batteries/${ID}`]: saving(bodies),
    },
    expectV1: [{ method: 'POST', path: '/solar/battery-study' }],
    expectV2: [{ method: 'PUT', path: `/api/v2/studies/batteries/${ID}` }],
    check: (o) => assert.equal(o.cost, 6200),
  });
  for (const body of bodies) {
    assert.deepEqual(body.batteriesConfiguration.cost, { value: 6200, units: '€' });
    assert.equal(body.economicResults.totalCost, 6200);
  }

  await parity({
    name: 'get summary incomplete',
    args: ['battery-studies', 'get', ID, '--summary'],
    v1: { [`GET /solar/battery-study/findById/${ID}`]: base },
    v2: { [`GET /api/v2/studies/batteries/${ID}`]: base },
    expectV1: [{ method: 'GET', path: `/solar/battery-study/findById/${ID}` }],
    expectV2: [{ method: 'GET', path: `/api/v2/studies/batteries/${ID}` }],
    check: (o) => {
      assert.equal(o.complete, false);
      assert.deepEqual(o.missing, ['battery (set-battery --battery-id)', 'strategy (set-battery --strategy)']);
      assert.equal(o.consumption, undefined, 'no curves in the summary');
    },
  });
  const done = bodies[0];
  await parity({
    name: 'get summary complete',
    args: ['battery-studies', 'get', ID, '--summary'],
    v1: { [`GET /solar/battery-study/findById/${ID}`]: done },
    v2: { [`GET /api/v2/studies/batteries/${ID}`]: done },
    expectV1: [],
    expectV2: [],
    check: (o) => {
      assert.equal(o.complete, true);
      assert.equal(o.batteryId, 5);
      assert.equal(o.capacity, 10);
      assert.equal(o.strategy, 'timeOfUse');
    },
  });
});

test('consumption plant-curves: a year says on stderr that it is working; stdout is still the JSON result', async () => {
  const PLANT = 'fronius:abc:1';
  const r = { plantId: PLANT, from: '2025-01-01', to: '2025-12-31', curves: { consumption: { available: true, days: [], totalKwh: 0, missingHours: 0 } }, notes: [] };
  const path = `/integrations/monitoring/plants/${encodeURIComponent(PLANT)}/study-curves`;
  const out = await parity({
    name: 'plant curves progress',
    args: ['consumption', 'plant-curves', PLANT, '--from', '2025-01-01', '--to', '2025-12-31', '--metrics', 'consumption'],
    v1: { [`GET ${path}`]: r },
    v2: { [`GET /api/v2/connect/monitoring/plants/${encodeURIComponent(PLANT)}/study-curves`]: env(r) },
    expectV1: [{ method: 'GET', path }],
    expectV2: [{ method: 'GET', path: `/api/v2/connect/monitoring/plants/${encodeURIComponent(PLANT)}/study-curves` }],
  });
  const lines = out.v1.stderr.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].progress, 'plant-curves');
  assert.equal(lines[0].status, 'started');
  assert.equal(lines[0].days, 365);
  assert.equal(lines.at(-1).status, 'done');
});

test('studies set … on a battery study file: a clear error instead of stepsProgress', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'not-solar-'));
  const file = join(dir, 'bateria.json');
  writeFileSync(file, JSON.stringify({ name: 'x', market: 'es', clientDetails: { name: 'Ana' }, hasSolarInstallation: true, consumption: { days: [] } }));
  const home = tempHome(profileWith('t'));
  const r = await runCli(['studies', 'set', 'name', '--file', file, '--name', 'y'], { HOME: home });
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /battery study, not a solar study/);
  assert.match(r.stderr, /battery-studies .*set-tariff/);
  assert.doesNotMatch(r.stderr, /stepsProgress/);

  const other = join(dir, 'otro.json');
  writeFileSync(other, JSON.stringify({ name: 'x' }));
  const r2 = await runCli(['studies', 'set', 'name', '--file', other, '--name', 'y'], { HOME: home });
  assert.notEqual(r2.code, 0);
  assert.match(r2.stderr, /studies init/);
});
