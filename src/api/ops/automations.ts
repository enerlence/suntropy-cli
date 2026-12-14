/**
 * Automations (webhooks) and integrations with other platforms (HubSpot,
 * Odoo). v1 goes to the automation service (`/automations`), v2 to the
 * gateway (`/api/v2/automations`, `/api/v2/integrations`). v1 answers the raw
 * body, v2 wraps it in `data`: both sides return the same thing.
 */
import { operation, v1, v2 } from '../core.js';
import type { Json } from '../translate.js';

const S = { service: 'automations' as const };

type Id = { id: string | number };
type Deleted = { deleted: true; id: string | number };
const deleted = (_d: unknown, i: Id): Deleted => ({ deleted: true, id: i.id });

export interface WebhookRunInput {
  id: string | number;
  studyId?: string;
  data?: Json;
}

export interface LinksQuery {
  entityType: string;
  entityIds: string;
}

export interface LinkInput {
  provider: string;
  entityType: string;
  entityId: string;
  externalModel: string;
  externalId: string;
  externalLabel?: string;
}

export interface HubspotRequestInput {
  method: string;
  path: string;
  query?: Record<string, string>;
  body?: unknown;
}

export interface OdooRequestInput {
  model: string;
  method: string;
  body?: Json;
}

const hubspotRequestBody = (i: HubspotRequestInput): Json => ({
  method: i.method,
  path: i.path,
  ...(i.query && Object.keys(i.query).length ? { query: i.query } : {}),
  ...(i.body !== undefined ? { body: i.body } : {}),
});

const odooRequestBody = (i: OdooRequestInput): Json => ({
  model: i.model,
  method: i.method,
  ...(i.body !== undefined ? { body: i.body } : {}),
});

export interface ExecutionsQuery {
  id: string | number;
  limit?: number;
  status?: string;
}

const executionsQuery = (i: ExecutionsQuery) => ({
  ...(i.limit !== undefined ? { limit: String(i.limit) } : {}),
  ...(i.status ? { status: i.status } : {}),
});

export interface ProviderQuery {
  provider?: string;
}
const providerQuery = (i: ProviderQuery) => (i?.provider ? { provider: i.provider } : {});

const runBody = (i: WebhookRunInput): Json =>
  i.studyId !== undefined ? { studyId: i.studyId } : { data: i.data };

export const AUTOMATIONS = {
  /** Events, placeholders and formulas a webhook can use. */
  catalog: operation<void, unknown>('automations.catalog', {
    v1: v1('get', '/webhook/catalog', S),
    v2: v2('get', '/automations/catalog'),
  }),

  list: operation<void, unknown>('automations.webhooks.list', {
    v1: v1('get', '/webhook', S),
    v2: v2('get', '/automations/webhooks'),
  }),

  get: operation<Id, unknown>('automations.webhooks.get', {
    v1: v1('get', (i) => `/webhook/${i.id}`, S),
    v2: v2('get', (i) => `/automations/webhooks/${i.id}`),
  }),

  create: operation<{ webhook: Json }, unknown>('automations.webhooks.create', {
    v1: v1('post', '/webhook', { ...S, body: (i) => i.webhook }),
    v2: v2('post', '/automations/webhooks', { body: (i) => i.webhook }),
  }),

  update: operation<Id & { webhook: Json }, unknown>('automations.webhooks.update', {
    v1: v1('put', (i) => `/webhook/${i.id}`, { ...S, body: (i) => i.webhook }),
    v2: v2('put', (i) => `/automations/webhooks/${i.id}`, { body: (i) => i.webhook }),
  }),

  delete: operation<Id, Deleted>('automations.webhooks.delete', {
    v1: v1('delete', (i) => `/webhook/${i.id}`, { ...S, out: deleted }),
    v2: v2('delete', (i) => `/automations/webhooks/${i.id}`, { out: deleted }),
  }),

  /** Fires a webhook now with a study (`{ studyId }`) or raw data (`{ data }`) as its payload. */
  run: operation<WebhookRunInput, unknown>('automations.webhooks.run', {
    v1: v1('post', (i) => `/webhook/${i.id}/run`, { ...S, body: runBody, timeout: 120_000 }),
    v2: v2('post', (i) => `/automations/webhooks/${i.id}/run`, { body: runBody, timeout: 120_000 }),
  }),

  /** The latest runs of a webhook: code, answer, script logs and steps. */
  executions: operation<ExecutionsQuery, unknown>('automations.webhooks.executions', {
    v1: v1('get', (i) => `/webhook/${i.id}/executions`, { ...S, query: executionsQuery }),
    v2: v2('get', (i) => `/automations/webhooks/${i.id}/executions`, { query: executionsQuery }),
  }),

  execution: operation<Id & { executionId: string | number }, unknown>('automations.webhooks.execution', {
    v1: v1('get', (i) => `/webhook/${i.id}/executions/${i.executionId}`, S),
    v2: v2('get', (i) => `/automations/webhooks/${i.id}/executions/${i.executionId}`),
  }),
};

export const INTEGRATIONS = {
  overview: operation<void, unknown>('integrations.overview', {
    v1: v1('get', '/integrations/overview', S),
    v2: v2('get', '/integrations'),
  }),

  linksList: operation<LinksQuery, unknown>('integrations.links.list', {
    v1: v1('get', '/integrations/links', { ...S, query: (i) => ({ ...i }) }),
    v2: v2('get', '/integrations/links', { query: (i) => ({ ...i }) }),
  }),

  linksSet: operation<LinkInput, unknown>('integrations.links.set', {
    v1: v1('put', '/integrations/links', { ...S, body: (i) => ({ ...i }) }),
    v2: v2('put', '/integrations/links', { body: (i) => ({ ...i }) }),
  }),

  linksDelete: operation<Id, Deleted>('integrations.links.delete', {
    v1: v1('delete', (i) => `/integrations/links/${i.id}`, { ...S, out: deleted }),
    v2: v2('delete', (i) => `/integrations/links/${i.id}`, { out: deleted }),
  }),

  hubspotGet: operation<void, unknown>('integrations.hubspot.get', {
    v1: v1('get', '/integrations/connections/hubspot', S),
    v2: v2('get', '/integrations/hubspot'),
  }),

  hubspotProperties: operation<{ object: string }, unknown>('integrations.hubspot.properties', {
    v1: v1('get', '/integrations/connections/hubspot/properties', { ...S, query: (i) => ({ object: i.object }) }),
    v2: v2('get', '/integrations/hubspot/properties', { query: (i) => ({ object: i.object }) }),
  }),

  hubspotFlows: operation<{ contactToStudy: boolean }, unknown>('integrations.hubspot.flows', {
    v1: v1('patch', '/integrations/connections/hubspot/flows', { ...S, body: (i) => ({ contactToStudy: i.contactToStudy }) }),
    v2: v2('patch', '/integrations/hubspot/flows', { body: (i) => ({ contactToStudy: i.contactToStudy }) }),
  }),

  odooGet: operation<void, unknown>('integrations.odoo.get', {
    v1: v1('get', '/integrations/connections/odoo', S),
    v2: v2('get', '/integrations/odoo'),
  }),

  odooFlowsGet: operation<void, unknown>('integrations.odoo.flows.get', {
    v1: v1('get', '/integrations/connections/odoo/flows', S),
    v2: v2('get', '/integrations/odoo/flows'),
  }),

  /** Switches Odoo → Suntropy flows on/off: creates or removes the rules in the account's Odoo. */
  odooFlowsSet: operation<{ partnerToStudy?: boolean; leadToStudy?: boolean }, unknown>('integrations.odoo.flows.set', {
    v1: v1('patch', '/integrations/connections/odoo/flows', { ...S, body: (i) => ({ ...i }), timeout: 60_000 }),
    v2: v2('patch', '/integrations/odoo/flows', { body: (i) => ({ ...i }), timeout: 60_000 }),
  }),

  odooFields: operation<{ model: string }, unknown>('integrations.odoo.fields', {
    v1: v1('get', '/integrations/connections/odoo/fields', { ...S, query: (i) => ({ model: i.model }) }),
    v2: v2('get', '/integrations/odoo/fields', { query: (i) => ({ model: i.model }) }),
  }),

  odooRules: operation<void, unknown>('integrations.odoo.rules.list', {
    v1: v1('get', '/integrations/connections/odoo/webhooks', S),
    v2: v2('get', '/integrations/odoo/webhooks'),
  }),

  /** What may change in an Odoo rule: `active` and/or `description` (plain text, ≤ 2000 chars). */
  odooRuleUpdate: operation<Id & { active?: boolean; description?: string }, unknown>('integrations.odoo.rules.set', {
    v1: v1('patch', (i) => `/integrations/connections/odoo/webhooks/${i.id}`, { ...S, body: ({ id: _id, ...patch }) => patch }),
    v2: v2('patch', (i) => `/integrations/odoo/webhooks/${i.id}`, { body: ({ id: _id, ...patch }) => patch }),
  }),

  /** A call to HubSpot's API with the account's stored connection: `{ status, result }`. */
  hubspotRequest: operation<HubspotRequestInput, unknown>('integrations.hubspot.request', {
    v1: v1('post', '/integrations/connections/hubspot/request', { ...S, body: hubspotRequestBody, timeout: 60_000 }),
    v2: v2('post', '/integrations/hubspot/request', { body: hubspotRequestBody, timeout: 60_000 }),
  }),

  /** A call to Odoo (`model.method`) with the account's stored connection: `{ result }`. */
  odooRequest: operation<OdooRequestInput, unknown>('integrations.odoo.request', {
    v1: v1('post', '/integrations/connections/odoo/request', { ...S, body: odooRequestBody, timeout: 60_000 }),
    v2: v2('post', '/integrations/odoo/request', { body: odooRequestBody, timeout: 60_000 }),
  }),

  /** Inbound rules of every platform (HubSpot, Odoo…), one shape for all. */
  rulesList: operation<ProviderQuery, unknown>('integrations.rules.list', {
    v1: v1('get', '/integrations/rules', { ...S, query: providerQuery }),
    v2: v2('get', '/integrations/rules', { query: providerQuery }),
  }),

  rulesCapabilities: operation<ProviderQuery, unknown>('integrations.rules.capabilities', {
    v1: v1('get', '/integrations/rules/capabilities', { ...S, query: providerQuery }),
    v2: v2('get', '/integrations/rules/capabilities', { query: providerQuery }),
  }),

  ruleGet: operation<Id, unknown>('integrations.rules.get', {
    v1: v1('get', (i) => `/integrations/rules/${i.id}`, S),
    v2: v2('get', (i) => `/integrations/rules/${i.id}`),
  }),

  ruleCreate: operation<{ rule: Json }, unknown>('integrations.rules.create', {
    v1: v1('post', '/integrations/rules', { ...S, body: (i) => i.rule, timeout: 60_000 }),
    v2: v2('post', '/integrations/rules', { body: (i) => i.rule, timeout: 60_000 }),
  }),

  ruleUpdate: operation<Id & { rule: Json }, unknown>('integrations.rules.update', {
    v1: v1('patch', (i) => `/integrations/rules/${i.id}`, { ...S, body: (i) => i.rule, timeout: 60_000 }),
    v2: v2('patch', (i) => `/integrations/rules/${i.id}`, { body: (i) => i.rule, timeout: 60_000 }),
  }),

  ruleDelete: operation<Id, Deleted>('integrations.rules.delete', {
    v1: v1('delete', (i) => `/integrations/rules/${i.id}`, { ...S, out: deleted }),
    v2: v2('delete', (i) => `/integrations/rules/${i.id}`, { out: deleted }),
  }),

  /** Runs a rule now over one record of its platform (its steps really run). */
  ruleRun: operation<Id & { objectId: string }, unknown>('integrations.rules.run', {
    v1: v1('post', (i) => `/integrations/rules/${i.id}/run`, { ...S, body: (i) => ({ objectId: i.objectId }), timeout: 120_000 }),
    v2: v2('post', (i) => `/integrations/rules/${i.id}/run`, { body: (i) => ({ objectId: i.objectId }), timeout: 120_000 }),
  }),

  ruleExecutions: operation<ExecutionsQuery, unknown>('integrations.rules.executions', {
    v1: v1('get', (i) => `/integrations/rules/${i.id}/executions`, { ...S, query: executionsQuery }),
    v2: v2('get', (i) => `/integrations/rules/${i.id}/executions`, { query: executionsQuery }),
  }),

  hubspotRulesList: operation<void, unknown>('integrations.hubspot.rules.list', {
    v1: v1('get', '/integrations/connections/hubspot/rules', S),
    v2: v2('get', '/integrations/hubspot/rules'),
  }),

  hubspotRuleGet: operation<Id, unknown>('integrations.hubspot.rules.get', {
    v1: v1('get', (i) => `/integrations/connections/hubspot/rules/${i.id}`, S),
    v2: v2('get', (i) => `/integrations/hubspot/rules/${i.id}`),
  }),

  hubspotRuleCreate: operation<{ rule: Json }, unknown>('integrations.hubspot.rules.create', {
    v1: v1('post', '/integrations/connections/hubspot/rules', { ...S, body: (i) => i.rule }),
    v2: v2('post', '/integrations/hubspot/rules', { body: (i) => i.rule }),
  }),

  hubspotRuleUpdate: operation<Id & { rule: Json }, unknown>('integrations.hubspot.rules.update', {
    v1: v1('patch', (i) => `/integrations/connections/hubspot/rules/${i.id}`, { ...S, body: (i) => i.rule }),
    v2: v2('patch', (i) => `/integrations/hubspot/rules/${i.id}`, { body: (i) => i.rule }),
  }),

  hubspotRuleDelete: operation<Id, Deleted>('integrations.hubspot.rules.delete', {
    v1: v1('delete', (i) => `/integrations/connections/hubspot/rules/${i.id}`, { ...S, out: deleted }),
    v2: v2('delete', (i) => `/integrations/hubspot/rules/${i.id}`, { out: deleted }),
  }),

  /** Runs a rule now over one HubSpot record (its steps really run). */
  hubspotRuleRun: operation<Id & { objectId: string }, unknown>('integrations.hubspot.rules.run', {
    v1: v1('post', (i) => `/integrations/connections/hubspot/rules/${i.id}/run`, { ...S, body: (i) => ({ objectId: i.objectId }), timeout: 120_000 }),
    v2: v2('post', (i) => `/integrations/hubspot/rules/${i.id}/run`, { body: (i) => ({ objectId: i.objectId }), timeout: 120_000 }),
  }),

  hubspotRuleExecutions: operation<ExecutionsQuery, unknown>('integrations.hubspot.rules.executions', {
    v1: v1('get', (i) => `/integrations/connections/hubspot/rules/${i.id}/executions`, { ...S, query: executionsQuery }),
    v2: v2('get', (i) => `/integrations/hubspot/rules/${i.id}/executions`, { query: executionsQuery }),
  }),

  odooRuleDelete: operation<Id, Deleted>('integrations.odoo.rules.delete', {
    v1: v1('delete', (i) => `/integrations/connections/odoo/webhooks/${i.id}`, { ...S, out: deleted }),
    v2: v2('delete', (i) => `/integrations/odoo/webhooks/${i.id}`, { out: deleted }),
  }),
};
