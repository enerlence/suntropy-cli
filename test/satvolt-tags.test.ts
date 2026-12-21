import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, profileWith, runCli, tempHome } from './helpers.js';

test('campaign and template tags go to the right endpoints', async () => {
  const api = await fakeServer(() => ({ body: { data: { items: [], total: 0, limit: 50, offset: 0 } } }));
  const env = { HOME: tempHome(profileWith('eyJ.local')), SUNTROPY_SATVOLT_URL: api.url };
  const command = (...args: string[]) => runCli(['satvolt', ...args], env);
  try {
    assert.equal((await command('campaigns', 'tag', '155', 'sonda', 'greenvolt')).code, 0);
    assert.equal((await command('campaigns', 'tag', '47', '--clear')).code, 0);
    assert.equal((await command('campaigns', 'tag', '47')).code, 1);
    assert.equal((await command('campaigns', 'tags')).code, 0);
    assert.equal((await command('campaigns', 'list', '--tag', 'sonda, completo')).code, 0);
    assert.equal((await command('templates', 'patch', 'Sonda', '--tags', 'sonda,demanda')).code, 0);
    assert.equal((await command('templates', 'create', '--name', 'S', '--from-campaign', '62', '--tags', 'sonda')).code, 0);
    assert.equal(
      (await command('campaigns', 'create', '--name', 'C', '--template', 'Sonda', '--circle', '43,-3', '--radius', '500', '--tags', 'piloto')).code,
      0,
    );
    const reqs = api.requests.map((r) => [r.method, r.url, r.body]);
    assert.deepEqual(reqs.slice(0, 3), [
      ['PATCH', '/api/v1/campaigns/155/tags', { tags: ['sonda', 'greenvolt'] }],
      ['PATCH', '/api/v1/campaigns/47/tags', { tags: [] }],
      ['GET', '/api/v1/campaigns/tags', undefined],
    ]);
    assert.equal(reqs[3][0], 'GET');
    assert.match(String(reqs[3][1]), /^\/api\/v1\/campaigns\?/);
    assert.match(decodeURIComponent(String(reqs[3][1])), /tag=sonda,completo/);
    assert.deepEqual(reqs[4], ['PATCH', '/api/v1/campaign-templates/Sonda', { tags: ['sonda', 'demanda'] }]);
    assert.deepEqual(reqs[5], ['POST', '/api/v1/campaign-templates', { name: 'S', fromCampaignId: 62, tags: ['sonda'] }]);
    assert.equal(reqs[6][1], '/api/v1/campaigns');
    assert.deepEqual((reqs[6][2] as any).tags, ['piloto']);
    assert.equal((reqs[6][2] as any).templateId, 'Sonda');
  } finally {
    await api.close();
  }
});
