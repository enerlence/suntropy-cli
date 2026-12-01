import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, page, parity } from './parity-helpers.js';
import { catalogItemFromV1 } from '../src/api/ops/catalog.js';
import { classifyPath } from '../src/access.js';

/** A catalogue item as Solar's v1 search answers it. */
const V1_ITEM = {
  externalId: '62993',
  type: 'panel',
  manufacturer: 'Jinko Solar Co., Ltd.',
  model: 'JKM440N-54HL4',
  peakPower: 440,
  hasDatasheet: true,
  countries: ['*'],
  availableInCountry: true,
  device: { name: 'JKM440N-54HL4', peakPower: 440, width: 1134, heigth: 1722, depth: 30 },
  extra: { technology: 'Mono-c-Si' },
  catalogDeviceId: 15042,
  inClientInventory: true,
};
const V1_NEW = { ...V1_ITEM, externalId: '62994', model: 'JKM440N-54HL4-V', catalogDeviceId: null, inClientInventory: false };
/** The same items as v2 answers them. */
const V2_ITEMS = [catalogItemFromV1(V1_ITEM), catalogItemFromV1(V1_NEW)];

test('inventory catalog search: v1 search with type/page, v2 catalog route with limit/offset, same output', () =>
  parity({
    name: 'catalog search',
    args: ['inventory', 'catalog', 'search', 'panels', '--brand', 'jinko', '--min-power', '430', '--limit', '2', '--offset', '2'],
    v1: { 'GET /solar/inventory-catalog/search': { type: 'panel', page: 2, pageSize: 2, total: 5, items: [V1_ITEM, V1_NEW] } },
    v2: { 'GET /api/v2/inventory/catalog/panels': page(V2_ITEMS, 5, 2, 2) },
    expectV1: [
      {
        method: 'GET',
        path: '/solar/inventory-catalog/search',
        query: { type: 'panel', brand: 'jinko', minPower: '430', page: '2', pageSize: '2', name: null },
      },
    ],
    expectV2: [
      {
        method: 'GET',
        path: '/api/v2/inventory/catalog/panels',
        query: { brand: 'jinko', minPower: '430', limit: '2', offset: '2', model: null },
      },
    ],
    check: (o) => {
      assert.equal(o.total, 5);
      assert.deepEqual(o.data[0], {
        catalogId: 62993,
        manufacturer: 'Jinko Solar Co., Ltd.',
        model: 'JKM440N-54HL4',
        peakPower: 440,
        hasDatasheet: true,
        inInventory: true,
        inventoryId: 15042,
      });
      assert.equal(o.data[1].inventoryId, null);
    },
  }).then(() => undefined));

test('inventory catalog search --fields specs shows the datasheet values', () =>
  parity({
    name: 'catalog specs',
    args: ['inventory', 'catalog', 'search', 'batteries', '--model', 'LV', '--fields', 'catalogId,specs'],
    v1: { 'GET /solar/inventory-catalog/search': { type: 'battery', page: 1, pageSize: 20, total: 1, items: [{ ...V1_ITEM, type: 'battery', peakPower: undefined, capacity: 5.12, device: { capacity: 5.12 } }] } },
    v2: { 'GET /api/v2/inventory/catalog/batteries': page([{ ...catalogItemFromV1({ ...V1_ITEM, peakPower: undefined, capacity: 5.12, device: { capacity: 5.12 } }) }], 1, 20, 0) },
    expectV1: [{ method: 'GET', path: '/solar/inventory-catalog/search', query: { type: 'battery', name: 'LV' } }],
    expectV2: [{ method: 'GET', path: '/api/v2/inventory/catalog/batteries', query: { model: 'LV' } }],
    check: (o) => assert.deepEqual(o.data[0], { catalogId: 62993, specs: { capacity: 5.12 } }),
  }).then(() => undefined));

test('inventory catalog import: same { item, added, validation } from both versions', () => {
  const validation = { verdict: 'warning', issues: ['STC_POWER_MISMATCH: x'], jev: null, checkedAt: '2026-11-30T08:00:00Z' };
  const device = { solarPanelId: 15042, name: 'JKM440N-54HL4', importedFromCatalog: true };
  return parity({
    name: 'catalog import',
    args: ['inventory', 'catalog', 'import', 'panels', '62993'],
    v1: {
      'POST /solar/inventory-catalog/import': {
        type: 'panel',
        device: { ...device, clientUID: 'suntropy-catalog' },
        validation,
        addedToInventory: true,
        createdInCatalog: false,
      },
    },
    v2: {
      'POST /api/v2/inventory/catalog/panels/62993/import': env({ item: { ...device, clientUID: 'client-1' }, added: true, validation }),
    },
    expectV1: [{ method: 'POST', path: '/solar/inventory-catalog/import', body: { type: 'panel', externalId: '62993' } }],
    expectV2: [{ method: 'POST', path: '/api/v2/inventory/catalog/panels/62993/import', body: {} }],
    check: (o) => {
      assert.equal(o.added, true);
      assert.equal(o.item.clientUID, 'client-1');
      assert.equal(o.validation.verdict, 'warning');
    },
  }).then(() => undefined);
});

test('inventory catalog: argument errors stop before any request', async () => {
  for (const args of [
    ['inventory', 'catalog', 'search', 'chargers', '--brand', 'x'],
    ['inventory', 'catalog', 'search', 'panels'],
    ['inventory', 'catalog', 'search', 'panels', '--brand', 'x', '--limit', '10', '--offset', '5'],
    ['inventory', 'catalog', 'search', 'panels', '--brand', 'x', '--limit', '80'],
    ['inventory', 'catalog', 'import', 'panels', 'abc'],
  ]) {
    const r = await parity({ name: args.join(' '), args, v1: {}, v2: {}, expectV1: [], expectV2: [], code: 1 });
    assert.equal(r.v1.requests.length, 0, args.join(' '));
    assert.equal(r.v2.requests.length, 0, args.join(' '));
  }
});

test('access tiers: catalog search is read, catalog import is write', () => {
  assert.equal(classifyPath(['inventory', 'catalog', 'search']), 'read');
  assert.equal(classifyPath(['inventory', 'catalog', 'import']), 'write');
});
