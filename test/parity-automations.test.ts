import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, page, parity, type Case } from './parity-helpers.js';
import { runCli, tempHome } from './helpers.js';
import { classifyPath } from '../src/access.js';

const A = '/automations';
const CATALOG = { eventTypes: [{ type: 'WON_SOLAR_STUDY_STATE', description: 'won', placeholders: {}, formulas: true }], formulas: [], syntax: {} };
const WEBHOOK = {
  label: 'Won -> HubSpot',
  eventType: 'WON_SOLAR_STUDY_STATE',
  httpVerb: 'POST',
  bodyFormat: 'json',
  enabled: true,
  url: 'https://api.hubapi.com/crm/v3/objects/deals',
  bodyJson: '{"properties":{"dealname":"Won: ${name}"}}',
  webhookConfig: { useIntegrationConnection: 'hubspot' },
};
const SAVED = { idWebhook: 7, ...WEBHOOK };
const META = [{ idSolarStudyMetadata: 1, solarStudyId: 'a'.repeat(24), clientName: 'Ana', integrationProvider: 'hubspot', referenceId: '123' }];

const cases: Case[] = [
  {
    name: 'automations catalog: v1 automation service, v2 gateway (data unwrapped)',
    args: ['automations', 'catalog'],
    v1: { [`GET ${A}/webhook/catalog`]: CATALOG },
    v2: { 'GET /api/v2/automations/catalog': env(CATALOG) },
    expectV1: [{ method: 'GET', path: `${A}/webhook/catalog` }],
    expectV2: [{ method: 'GET', path: '/api/v2/automations/catalog' }],
    check: (o) => assert.deepEqual(o, CATALOG),
  },
  {
    name: 'automations webhooks create --body',
    args: ['automations', 'webhooks', 'create', '--body', JSON.stringify(WEBHOOK)],
    v1: { [`POST ${A}/webhook`]: SAVED },
    v2: { 'POST /api/v2/automations/webhooks': env(SAVED) },
    expectV1: [{ method: 'POST', path: `${A}/webhook`, body: WEBHOOK }],
    expectV2: [{ method: 'POST', path: '/api/v2/automations/webhooks', body: WEBHOOK }],
    check: (o) => assert.equal(o.idWebhook, 7),
  },
  {
    name: 'automations webhooks run --study',
    args: ['automations', 'webhooks', 'run', '7', '--study', 'b'.repeat(24)],
    v1: { [`POST ${A}/webhook/7/run`]: { status: 200, response: 'ok' } },
    v2: { 'POST /api/v2/automations/webhooks/7/run': env({ status: 200, response: 'ok' }) },
    expectV1: [{ method: 'POST', path: `${A}/webhook/7/run`, body: { studyId: 'b'.repeat(24) } }],
    expectV2: [{ method: 'POST', path: '/api/v2/automations/webhooks/7/run', body: { studyId: 'b'.repeat(24) } }],
  },
  {
    name: 'automations webhooks delete: same normalised output',
    args: ['automations', 'webhooks', 'delete', '7'],
    v1: { [`DELETE ${A}/webhook/7`]: { affected: 1 } },
    v2: { 'DELETE /api/v2/automations/webhooks/7': { status: 204 } },
    expectV1: [{ method: 'DELETE', path: `${A}/webhook/7` }],
    expectV2: [{ method: 'DELETE', path: '/api/v2/automations/webhooks/7' }],
    check: (o) => assert.deepEqual(o, { deleted: true, id: '7' }),
  },
  {
    name: 'integrations overview',
    args: ['integrations', 'overview'],
    v1: { [`GET ${A}/integrations/overview`]: { providers: [] } },
    v2: { 'GET /api/v2/integrations': env({ providers: [] }) },
    expectV1: [{ method: 'GET', path: `${A}/integrations/overview` }],
    expectV2: [{ method: 'GET', path: '/api/v2/integrations' }],
  },
  {
    name: 'integrations links list',
    args: ['integrations', 'links', 'list', '--entity-type', 'solarStudy', '--ids', 'a,b'],
    v1: { [`GET ${A}/integrations/links`]: [] },
    v2: { 'GET /api/v2/integrations/links': env([]) },
    expectV1: [{ method: 'GET', path: `${A}/integrations/links`, query: { entityType: 'solarStudy', entityIds: 'a,b' } }],
    expectV2: [{ method: 'GET', path: '/api/v2/integrations/links', query: { entityType: 'solarStudy', entityIds: 'a,b' } }],
  },
  {
    name: 'integrations links set',
    args: ['integrations', 'links', 'set', '--provider', 'odoo', '--entity-type', 'solarStudy', '--entity-id', 'x1', '--external-model', 'crm.lead', '--external-id', '55'],
    v1: { [`PUT ${A}/integrations/links`]: { idIntegrationLink: 3 } },
    v2: { 'PUT /api/v2/integrations/links': env({ idIntegrationLink: 3 }) },
    expectV1: [{ method: 'PUT', path: `${A}/integrations/links`, body: { provider: 'odoo', entityType: 'solarStudy', entityId: 'x1', externalModel: 'crm.lead', externalId: '55' } }],
    expectV2: [{ method: 'PUT', path: '/api/v2/integrations/links', body: { provider: 'odoo', entityType: 'solarStudy', entityId: 'x1', externalModel: 'crm.lead', externalId: '55' } }],
  },
  {
    name: 'integrations hubspot properties --object',
    args: ['integrations', 'hubspot', 'properties', '--object', 'deals'],
    v1: { [`GET ${A}/integrations/connections/hubspot/properties`]: [{ name: 'dealname', label: 'Deal name' }] },
    v2: { 'GET /api/v2/integrations/hubspot/properties': env([{ name: 'dealname', label: 'Deal name' }]) },
    expectV1: [{ method: 'GET', path: `${A}/integrations/connections/hubspot/properties`, query: { object: 'deals' } }],
    expectV2: [{ method: 'GET', path: '/api/v2/integrations/hubspot/properties', query: { object: 'deals' } }],
  },
  {
    name: 'integrations hubspot flows --contact-to-study off',
    args: ['integrations', 'hubspot', 'flows', '--contact-to-study', 'off'],
    v1: { [`PATCH ${A}/integrations/connections/hubspot/flows`]: { flows: { contactToStudy: false } } },
    v2: { 'PATCH /api/v2/integrations/hubspot/flows': env({ flows: { contactToStudy: false } }) },
    expectV1: [{ method: 'PATCH', path: `${A}/integrations/connections/hubspot/flows`, body: { contactToStudy: false } }],
    expectV2: [{ method: 'PATCH', path: '/api/v2/integrations/hubspot/flows', body: { contactToStudy: false } }],
  },
  {
    name: 'integrations odoo fields --model',
    args: ['integrations', 'odoo', 'fields', '--model', 'crm.lead'],
    v1: { [`GET ${A}/integrations/connections/odoo/fields`]: { name: 'Name' } },
    v2: { 'GET /api/v2/integrations/odoo/fields': env({ name: 'Name' }) },
    expectV1: [{ method: 'GET', path: `${A}/integrations/connections/odoo/fields`, query: { model: 'crm.lead' } }],
    expectV2: [{ method: 'GET', path: '/api/v2/integrations/odoo/fields', query: { model: 'crm.lead' } }],
  },
  {
    name: 'integrations odoo rules set --active on --description',
    args: ['integrations', 'odoo', 'rules', 'set', '31', '--active', 'on', '--description', 'Leads'],
    v1: { [`PATCH ${A}/integrations/connections/odoo/webhooks/31`]: { id: 31, active: true } },
    v2: { 'PATCH /api/v2/integrations/odoo/webhooks/31': env({ id: 31, active: true }) },
    expectV1: [{ method: 'PATCH', path: `${A}/integrations/connections/odoo/webhooks/31`, body: { active: true, description: 'Leads' } }],
    expectV2: [{ method: 'PATCH', path: '/api/v2/integrations/odoo/webhooks/31', body: { active: true, description: 'Leads' } }],
    check: (o) => assert.deepEqual(o, { id: 31, active: true }),
  },
  {
    name: 'integrations odoo rules delete',
    args: ['integrations', 'odoo', 'rules', 'delete', '31'],
    v1: { [`DELETE ${A}/integrations/connections/odoo/webhooks/31`]: { deleted: true } },
    v2: { 'DELETE /api/v2/integrations/odoo/webhooks/31': env({ deleted: true }) },
    expectV1: [{ method: 'DELETE', path: `${A}/integrations/connections/odoo/webhooks/31` }],
    expectV2: [{ method: 'DELETE', path: '/api/v2/integrations/odoo/webhooks/31' }],
  },
  {
    name: 'studies list --integration-provider --reference-id: arrays in the v1 filters, query in v2',
    args: ['studies', 'list', '--integration-provider', 'hubspot', '--reference-id', '123'],
    v1: { 'POST /solar/solar-study/findWithPaginationAndFilters': [META, 1] },
    v2: { 'GET /api/v2/studies/solar': page(META, 1, 20, 0) },
    expectV1: [
      {
        method: 'POST',
        path: '/solar/solar-study/findWithPaginationAndFilters',
        body: { closed: false, won: false, integrationProvider: ['hubspot'], referenceId: ['123'] },
      },
    ],
    expectV2: [{ method: 'GET', path: '/api/v2/studies/solar', query: { integrationProvider: 'hubspot', referenceId: '123' } }],
    check: (o) => assert.equal(o.total, 1),
  },
];

for (const c of cases) test(c.name, () => parity(c).then(() => undefined));

test('rules set without a change fails before any request', async () => {
  const r = await runCli(['integrations', 'odoo', 'rules', 'set', '31'], { HOME: tempHome() });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Nothing to change/);
});

test('webhooks run needs exactly one of --study / --data', async () => {
  const r = await runCli(['automations', 'webhooks', 'run', '7'], { HOME: tempHome() });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /--study/);
});

test('write and delete commands are gated by the permission tier', () => {
  assert.equal(classifyPath(['automations', 'catalog']), 'read');
  assert.equal(classifyPath(['integrations', 'hubspot', 'flows']), 'write');
  assert.equal(classifyPath(['integrations', 'odoo', 'rules', 'set']), 'write');
  assert.equal(classifyPath(['automations', 'webhooks', 'run']), 'write');
  assert.equal(classifyPath(['integrations', 'links', 'delete']), 'delete');
});
