import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, profileWith, runCli, tempHome } from './helpers.js';

test('clusters use their indexed territory and leave business discovery explicit', async () => {
  const api = await fakeServer(() => ({ body: { data: {} } }));
  const env = { HOME: tempHome(profileWith('eyJ.local')), SUNTROPY_SATVOLT_URL: api.url };
  const selection = { leadSource: 'parcel_clusters', parcelClusters: { dataset: 'test', use: 'industrial', layers: [] } };
  const command = (...args: string[]) => runCli(['satvolt', ...args], env);
  try {
    assert.equal((await command('catalog', 'parcel-clusters')).code, 0);
    assert.equal((await command('campaigns', 'estimate', '--data', JSON.stringify(selection))).code, 0);
    assert.equal((await command('campaigns', 'create', '--data', JSON.stringify(selection), '--name', 'Parcels')).code, 0);
    assert.equal((await command('export-tables', 'patch', 'table', '--row-mode', 'google_places')).code, 0);
    assert.equal((await command('campaigns', 'estimate', '--data', JSON.stringify(selection), '--circle', '43,-3', '--radius', '500')).code, 1);
    assert.deepEqual(api.requests.map(r => [r.method, r.url, r.body]), [
      ['GET', '/api/v1/catalog/parcel-clusters', undefined],
      ['POST', '/api/v1/campaigns/estimate', selection],
      ['POST', '/api/v1/campaigns', { ...selection, name: 'Parcels' }],
      ['PATCH', '/api/v1/export-tables/table', { rowMode: 'google_places' }],
    ]);
  } finally {
    await api.close();
  }
});
