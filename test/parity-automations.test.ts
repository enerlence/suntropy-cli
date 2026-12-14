import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env, page, parity, type Case } from './parity-helpers.js';
import { runCli, tempHome } from './helpers.js';
import { classifyPath } from '../src/access.js';
import { hubspotTier, odooTier } from '../src/commands/integrations/index.js';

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
const RULE = { label: 'Qualified', objectType: 'contacts', trigger: 'propertyChange', propertyName: 'lifecyclestage', script: 'module.exports = async () => ({ skip: "x" })' };
const ODOO_RULE = { provider: 'odoo', label: 'Paneles', objectType: 'product.template', trigger: 'createdOrUpdated', watchFields: ['standard_price'], script: 'module.exports = async () => ({ skip: "x" })' };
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
    args: ['integrations', 'links', 'list', '--entity-type', 'solar-study', '--ids', 'a,b'],
    v1: { [`GET ${A}/integrations/links`]: [] },
    v2: { 'GET /api/v2/integrations/links': env([]) },
    expectV1: [{ method: 'GET', path: `${A}/integrations/links`, query: { entityType: 'solar-study', entityIds: 'a,b' } }],
    expectV2: [{ method: 'GET', path: '/api/v2/integrations/links', query: { entityType: 'solar-study', entityIds: 'a,b' } }],
  },
  {
    name: 'integrations links set',
    args: ['integrations', 'links', 'set', '--provider', 'odoo', '--entity-type', 'solarStudy', '--entity-id', 'x1', '--external-model', 'crm.lead', '--external-id', '55'],
    v1: { [`PUT ${A}/integrations/links`]: { idIntegrationLink: 3 } },
    v2: { 'PUT /api/v2/integrations/links': env({ idIntegrationLink: 3 }) },
    expectV1: [{ method: 'PUT', path: `${A}/integrations/links`, body: { provider: 'odoo', entityType: 'solar-study', entityId: 'x1', externalModel: 'crm.lead', externalId: '55' } }],
    expectV2: [{ method: 'PUT', path: '/api/v2/integrations/links', body: { provider: 'odoo', entityType: 'solar-study', entityId: 'x1', externalModel: 'crm.lead', externalId: '55' } }],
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
    name: 'integrations odoo flows (no flags): read',
    args: ['integrations', 'odoo', 'flows'],
    v1: { [`GET ${A}/integrations/connections/odoo/flows`]: { partnerToStudy: false, leadToStudy: true } },
    v2: { 'GET /api/v2/integrations/odoo/flows': env({ partnerToStudy: false, leadToStudy: true }) },
    expectV1: [{ method: 'GET', path: `${A}/integrations/connections/odoo/flows` }],
    expectV2: [{ method: 'GET', path: '/api/v2/integrations/odoo/flows' }],
    check: (o) => assert.deepEqual(o, { partnerToStudy: false, leadToStudy: true }),
  },
  {
    name: 'integrations odoo flows --lead-to-study on: patch with only that flag',
    args: ['integrations', 'odoo', 'flows', '--lead-to-study', 'on'],
    v1: { [`PATCH ${A}/integrations/connections/odoo/flows`]: { partnerToStudy: false, leadToStudy: true } },
    v2: { 'PATCH /api/v2/integrations/odoo/flows': env({ partnerToStudy: false, leadToStudy: true }) },
    expectV1: [{ method: 'PATCH', path: `${A}/integrations/connections/odoo/flows`, body: { leadToStudy: true } }],
    expectV2: [{ method: 'PATCH', path: '/api/v2/integrations/odoo/flows', body: { leadToStudy: true } }],
  },
  {
    name: 'integrations odoo flows with both flags',
    args: ['integrations', 'odoo', 'flows', '--partner-to-study', 'off', '--lead-to-study', 'on'],
    v1: { [`PATCH ${A}/integrations/connections/odoo/flows`]: { partnerToStudy: false, leadToStudy: true } },
    v2: { 'PATCH /api/v2/integrations/odoo/flows': env({ partnerToStudy: false, leadToStudy: true }) },
    expectV1: [{ method: 'PATCH', path: `${A}/integrations/connections/odoo/flows`, body: { partnerToStudy: false, leadToStudy: true } }],
    expectV2: [{ method: 'PATCH', path: '/api/v2/integrations/odoo/flows', body: { partnerToStudy: false, leadToStudy: true } }],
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
    name: 'integrations hubspot request: GET with --query, { status, result }',
    args: ['integrations', 'hubspot', 'request', '/crm/v3/objects/contacts/9', '--query', 'properties=email,firstname', '--query-json', '{"archived":false}'],
    v1: { [`POST ${A}/integrations/connections/hubspot/request`]: { status: 200, result: { id: '9' } } },
    v2: { 'POST /api/v2/integrations/hubspot/request': env({ status: 200, result: { id: '9' } }) },
    expectV1: [{ method: 'POST', path: `${A}/integrations/connections/hubspot/request`, body: { method: 'GET', path: '/crm/v3/objects/contacts/9', query: { archived: 'false', properties: 'email,firstname' } } }],
    expectV2: [{ method: 'POST', path: '/api/v2/integrations/hubspot/request', body: { method: 'GET', path: '/crm/v3/objects/contacts/9', query: { archived: 'false', properties: 'email,firstname' } } }],
    check: (o) => assert.deepEqual(o, { status: 200, result: { id: '9' } }),
  },
  {
    name: 'integrations hubspot request: POST with --body',
    args: ['integrations', 'hubspot', 'request', '/crm/v3/objects/deals', '--method', 'post', '--body', '{"properties":{"dealname":"x"}}'],
    v1: { [`POST ${A}/integrations/connections/hubspot/request`]: { status: 201, result: { id: '1' } } },
    v2: { 'POST /api/v2/integrations/hubspot/request': env({ status: 201, result: { id: '1' } }) },
    expectV1: [{ method: 'POST', path: `${A}/integrations/connections/hubspot/request`, body: { method: 'POST', path: '/crm/v3/objects/deals', body: { properties: { dealname: 'x' } } } }],
    expectV2: [{ method: 'POST', path: '/api/v2/integrations/hubspot/request', body: { method: 'POST', path: '/crm/v3/objects/deals', body: { properties: { dealname: 'x' } } } }],
  },
  {
    name: 'integrations odoo request <model> <method> --body',
    args: ['integrations', 'odoo', 'request', 'res.partner', 'search_read', '--body', '{"domain":[["name","ilike","TEST"]],"fields":["name"],"limit":2}'],
    v1: { [`POST ${A}/integrations/connections/odoo/request`]: { result: [{ id: 1, name: 'TEST' }] } },
    v2: { 'POST /api/v2/integrations/odoo/request': env({ result: [{ id: 1, name: 'TEST' }] }) },
    expectV1: [{ method: 'POST', path: `${A}/integrations/connections/odoo/request`, body: { model: 'res.partner', method: 'search_read', body: { domain: [['name', 'ilike', 'TEST']], fields: ['name'], limit: 2 } } }],
    expectV2: [{ method: 'POST', path: '/api/v2/integrations/odoo/request', body: { model: 'res.partner', method: 'search_read', body: { domain: [['name', 'ilike', 'TEST']], fields: ['name'], limit: 2 } } }],
    check: (o) => assert.deepEqual(o, { result: [{ id: 1, name: 'TEST' }] }),
  },
  {
    name: 'integrations odoo request: a 400 of the backend is an error in both',
    args: ['integrations', 'odoo', 'request', 'res.users', 'write'],
    v1: { [`POST ${A}/integrations/connections/odoo/request`]: { status: 400, body: { statusCode: 400, message: 'Modelo no permitido' } } },
    v2: { 'POST /api/v2/integrations/odoo/request': { status: 400, body: { error: { code: 'BAD_REQUEST', message: 'Modelo no permitido' }, requestId: 'r' } } },
    expectV1: [{ method: 'POST', path: `${A}/integrations/connections/odoo/request`, body: { model: 'res.users', method: 'write' } }],
    expectV2: [{ method: 'POST', path: '/api/v2/integrations/odoo/request', body: { model: 'res.users', method: 'write' } }],
    code: 1,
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
  {
    name: 'automations webhooks executions --status --limit',
    args: ['automations', 'webhooks', 'executions', '7', '--status', 'error', '--limit', '5'],
    v1: { [`GET ${A}/webhook/7/executions`]: [{ id: 1, status: 'error' }] },
    v2: { 'GET /api/v2/automations/webhooks/7/executions': env([{ id: 1, status: 'error' }]) },
    expectV1: [{ method: 'GET', path: `${A}/webhook/7/executions`, query: { status: 'error', limit: '5' } }],
    expectV2: [{ method: 'GET', path: '/api/v2/automations/webhooks/7/executions', query: { status: 'error', limit: '5' } }],
  },
  {
    name: 'automations webhooks execution',
    args: ['automations', 'webhooks', 'execution', '7', '99'],
    v1: { [`GET ${A}/webhook/7/executions/99`]: { id: 99 } },
    v2: { 'GET /api/v2/automations/webhooks/7/executions/99': env({ id: 99 }) },
    expectV1: [{ method: 'GET', path: `${A}/webhook/7/executions/99` }],
    expectV2: [{ method: 'GET', path: '/api/v2/automations/webhooks/7/executions/99' }],
  },
  {
    name: 'integrations hubspot rules create --body',
    args: ['integrations', 'hubspot', 'rules', 'create', '--body', JSON.stringify(RULE)],
    v1: { [`POST ${A}/integrations/connections/hubspot/rules`]: { id: 3, ...RULE } },
    v2: { 'POST /api/v2/integrations/hubspot/rules': env({ id: 3, ...RULE }) },
    expectV1: [{ method: 'POST', path: `${A}/integrations/connections/hubspot/rules`, body: RULE }],
    expectV2: [{ method: 'POST', path: '/api/v2/integrations/hubspot/rules', body: RULE }],
    check: (o) => assert.equal(o.id, 3),
  },
  {
    name: 'integrations rules list --provider',
    args: ['integrations', 'rules', 'list', '--provider', 'odoo'],
    v1: { [`GET ${A}/integrations/rules`]: [] },
    v2: { 'GET /api/v2/integrations/rules': env([]) },
    expectV1: [{ method: 'GET', path: `${A}/integrations/rules`, query: { provider: 'odoo' } }],
    expectV2: [{ method: 'GET', path: '/api/v2/integrations/rules', query: { provider: 'odoo' } }],
  },
  {
    name: 'integrations rules create --body',
    args: ['integrations', 'rules', 'create', '--body', JSON.stringify(ODOO_RULE)],
    v1: { [`POST ${A}/integrations/rules`]: { id: 4, ...ODOO_RULE } },
    v2: { 'POST /api/v2/integrations/rules': env({ id: 4, ...ODOO_RULE }) },
    expectV1: [{ method: 'POST', path: `${A}/integrations/rules`, body: ODOO_RULE }],
    expectV2: [{ method: 'POST', path: '/api/v2/integrations/rules', body: ODOO_RULE }],
  },
  {
    name: 'integrations rules run',
    args: ['integrations', 'rules', 'run', '4', '--object-id', '31'],
    v1: { [`POST ${A}/integrations/rules/4/run`]: { status: 'ok' } },
    v2: { 'POST /api/v2/integrations/rules/4/run': env({ status: 'ok' }) },
    expectV1: [{ method: 'POST', path: `${A}/integrations/rules/4/run`, body: { objectId: '31' } }],
    expectV2: [{ method: 'POST', path: '/api/v2/integrations/rules/4/run', body: { objectId: '31' } }],
  },
  {
    name: 'integrations hubspot rules update',
    args: ['integrations', 'hubspot', 'rules', 'update', '3', '--body', '{"enabled":true}'],
    v1: { [`PATCH ${A}/integrations/connections/hubspot/rules/3`]: { id: 3 } },
    v2: { 'PATCH /api/v2/integrations/hubspot/rules/3': env({ id: 3 }) },
    expectV1: [{ method: 'PATCH', path: `${A}/integrations/connections/hubspot/rules/3`, body: { enabled: true } }],
    expectV2: [{ method: 'PATCH', path: '/api/v2/integrations/hubspot/rules/3', body: { enabled: true } }],
  },
  {
    name: 'integrations hubspot rules run',
    args: ['integrations', 'hubspot', 'rules', 'run', '3', '--object-id', '555'],
    v1: { [`POST ${A}/integrations/connections/hubspot/rules/3/run`]: { status: 'ok' } },
    v2: { 'POST /api/v2/integrations/hubspot/rules/3/run': env({ status: 'ok' }) },
    expectV1: [{ method: 'POST', path: `${A}/integrations/connections/hubspot/rules/3/run`, body: { objectId: '555' } }],
    expectV2: [{ method: 'POST', path: '/api/v2/integrations/hubspot/rules/3/run', body: { objectId: '555' } }],
  },
  {
    name: 'integrations hubspot rules executions',
    args: ['integrations', 'hubspot', 'rules', 'executions', '3'],
    v1: { [`GET ${A}/integrations/connections/hubspot/rules/3/executions`]: [] },
    v2: { 'GET /api/v2/integrations/hubspot/rules/3/executions': env([]) },
    expectV1: [{ method: 'GET', path: `${A}/integrations/connections/hubspot/rules/3/executions` }],
    expectV2: [{ method: 'GET', path: '/api/v2/integrations/hubspot/rules/3/executions' }],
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
  assert.equal(classifyPath(['automations', 'webhooks', 'executions']), 'read');
  assert.equal(classifyPath(['automations', 'webhooks', 'set-script']), 'write');
  assert.equal(classifyPath(['integrations', 'hubspot', 'rules', 'list']), 'read');
  assert.equal(classifyPath(['integrations', 'hubspot', 'rules', 'run']), 'write');
  assert.equal(classifyPath(['integrations', 'hubspot', 'rules', 'delete']), 'delete');
});

test('request commands: the tier depends on what the call does', () => {
  assert.equal(classifyPath(['integrations', 'hubspot', 'request']), 'read');
  assert.equal(classifyPath(['integrations', 'odoo', 'request']), 'read');
  assert.equal(hubspotTier('GET', '/crm/v3/objects/contacts'), 'read');
  assert.equal(hubspotTier('POST', '/crm/v3/objects/deals/search'), 'read');
  assert.equal(hubspotTier('POST', '/crm/v3/objects/deals'), 'write');
  assert.equal(hubspotTier('DELETE', '/crm/v3/objects/deals/1'), 'delete');
  assert.equal(odooTier('search_read'), 'read');
  assert.equal(odooTier('write'), 'write');
  assert.equal(odooTier('unlink'), 'delete');
});

test('in the read profile a write request fails before any request; a read one is allowed through', async () => {
  const w = await runCli(['integrations', 'odoo', 'request', 'res.partner', 'create', '--body', '{"vals_list":[{"name":"x"}]}'], {
    HOME: tempHome(),
    SUNTROPY_COMMAND_PROFILE: 'read',
  });
  assert.equal(w.code, 1);
  assert.match(w.stderr, /COMMAND_PROFILE_DENIED/);
  const h = await runCli(['integrations', 'hubspot', 'request', '/settings/v3/users'], { HOME: tempHome() });
  assert.equal(h.code, 1);
  assert.match(h.stderr, /Only \/crm/);
});

test('odoo flows: read in the read profile, switching needs write', async () => {
  assert.equal(classifyPath(['integrations', 'odoo', 'flows']), 'read');
  const w = await runCli(['integrations', 'odoo', 'flows', '--lead-to-study', 'on'], { HOME: tempHome(), SUNTROPY_COMMAND_PROFILE: 'read' });
  assert.equal(w.code, 1);
  assert.match(w.stderr, /COMMAND_PROFILE_DENIED/);
});
