import { readFileSync } from 'fs';
import { Command } from 'commander';
import { handleApiError } from '../../client.js';
import { assertTierAllows, type CommandTier } from '../../access.js';
import { invoke, type Operation } from '../../api/core.js';
import { INTEGRATIONS } from '../../api/ops/automations.js';
import { output, outputError } from '../../output.js';
import { getGlobalOpts, readJsonObject } from '../automations/index.js';

const ENTITY_TYPE_HELP =
  'Type of the Suntropy record: solar-study, battery-study, heatpump-study, ve-charger-study, solar-panel, solar-inverter, battery, solar-kit, heatpump or ve-charger';

/** The API only knows kebab-case types; `solarStudy`, as the rest of the CLI writes it, is accepted too. */
const entityTypeArg = (value: string) => value.trim().replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();

/** `on`/`off` (also true/false, yes/no, 1/0) as a boolean. */
export function onOff(value: string, flag: string): boolean {
  const v = String(value).trim().toLowerCase();
  if (['on', 'true', 'yes', '1'].includes(v)) return true;
  if (['off', 'false', 'no', '0'].includes(v)) return false;
  throw new Error(`Invalid ${flag} "${value}". Use on or off.`);
}

const HUBSPOT_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
/** Odoo methods that only read: allowed in the `read` command profile. */
export const ODOO_READ_METHODS = new Set(['search_read', 'read', 'search', 'search_count', 'fields_get', 'name_search', 'read_group']);

/** Optional JSON from `--body` or `--file` (not both). */
function optionalJson(opts: { body?: string; file?: string }): unknown {
  if (opts.body && opts.file) throw new Error("Give the body with --body '<json>' or --file <path>, not both.");
  const text = opts.file ? readFileSync(opts.file, 'utf-8') : opts.body;
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`The body is not valid JSON: ${(err as Error).message}`);
  }
}

const collect = (v: string, prev: string[] = []) => [...prev, v];

/** `--query k=v` (repeatable) and/or `--query-json '{…}'` as one object of strings. */
function parseQuery(pairs: string[] | undefined, json: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (json) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch (err) {
      throw new Error(`--query-json is not valid JSON: ${(err as Error).message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('--query-json must be a JSON object.');
    for (const [k, v] of Object.entries(parsed)) out[k] = String(v);
  }
  for (const p of pairs ?? []) {
    const at = p.indexOf('=');
    if (at <= 0) throw new Error(`Invalid --query "${p}". Use key=value.`);
    out[p.slice(0, at)] = p.slice(at + 1);
  }
  return out;
}

/** What a HubSpot call needs from the command profile: GET and `POST …/search` only read. */
export function hubspotTier(method: string, path: string): CommandTier {
  if (method === 'GET' || (method === 'POST' && /\/search\/?$/.test(path.split('?')[0]))) return 'read';
  return method === 'DELETE' ? 'delete' : 'write';
}

/** What an Odoo call needs from the command profile, by its method. */
export function odooTier(method: string): CommandTier {
  return ODOO_READ_METHODS.has(method) ? 'read' : method === 'unlink' ? 'delete' : 'write';
}

const REQUEST_NOTE =
  'Uses the account\'s stored connection: credentials are never shown or needed. Meant to\n' +
  'diagnose and test flows. Any user can read; writes need an account admin. Keep results\n' +
  'small (limit, properties/fields).\n';

const HUBSPOT_OBJECTS = ['contacts', 'companies', 'deals', 'products'];

function action<I>(cmd: Command, op: Operation<I, unknown>, input: (...args: any[]) => I) {
  return async (...args: any[]) => {
    try {
      const global = getGlobalOpts(cmd);
      output(await invoke(op, global, input(...args)), global);
    } catch (err) {
      outputError(handleApiError(err));
    }
  };
}

export function registerIntegrationsCommands(program: Command): void {
  const integrations = program
    .command('integrations')
    .description(
      'Integrations of the account with other platforms (HubSpot, Odoo): connections, the\n' +
      'links between Suntropy records and theirs, and the flows. Connecting an account is done\n' +
      'in Suntropy (Settings > Automations); credentials never go through the CLI.',
    );

  integrations
    .command('overview')
    .description('Platforms the account is connected to, with what is linked to each.\nExample:\n  suntropy integrations overview')
    .action(action(integrations, INTEGRATIONS.overview, () => undefined));

  // --- rules (any platform → Suntropy) ---
  const inRules = integrations
    .command('rules')
    .description(
      'Inbound rules, the same for every platform (HubSpot, Odoo…): when a record is created\n' +
      'or changes there, Suntropy reads it and runs the rule\'s script (or a preset). Fields:\n' +
      '  provider       hubspot | odoo\n' +
      '  objectType     HubSpot: contacts | deals. Odoo: any model (product.product, crm.lead…)\n' +
      '  trigger        created | updated | createdOrUpdated\n' +
      '  watchFields    fields whose change fires it (updated / createdOrUpdated)\n' +
      '  value          optional: only when the one watched field changes to this value\n' +
      '  filter         Odoo domain, e.g. [["categ_id.name","ilike","Paneles"]]\n' +
      '  readFields     fields of the record to read; related: HubSpot associations\n' +
      '  script | preset  preset "study-from-record": a new contact or lead opens a study\n' +
      'What each platform can listen to: `suntropy integrations rules capabilities --provider odoo`.\n' +
      'In Odoo, Suntropy creates the automation rule in the account\'s Odoo; what rules and\n' +
      'webhooks write there does not fire rules again. Odoo only notifies stored fields: watch\n' +
      'a product cost (standard_price) on product.product, its name on product.template.\n' +
      'The script runs in an isolated sandbox with NO network:\n' +
      '  module.exports = async ({ trigger, record, links, rule }) => { ... }\n' +
      '`links` are the Suntropy records already linked to the record (update, do not duplicate).\n' +
      'It returns { skip: "reason" } or { steps: [...] }: request (provider + call), study.create,\n' +
      'inventory (action create | update | upsert, kind panels | inverters | batteries | kits |\n' +
      'chargers | charger-kits | custom-assets), file (the event PDF to HubSpot or an Odoo record)\n' +
      'and link. A panel, inverter or battery is not created without its required data\n' +
      '(manufacturer, power, dimensions…): `catalog: { model, brand }` in the step takes it from\n' +
      'the datasheet in Suntropy\'s catalogue. Test with `rules run` before enabling.',
    );

  const ruleInput = (opts: { file?: string; body?: string; scriptFile?: string }, required: boolean) => {
    let rule: Record<string, any> = {};
    if (opts.file || opts.body) rule = readJsonObject(opts, 'rule');
    else if (required) throw new Error('Give the rule with --file <path> or --body \'<json>\'.');
    if (opts.scriptFile) rule.script = readFileSync(opts.scriptFile, 'utf-8');
    if (!Object.keys(rule).length) throw new Error('Nothing to change: give --file, --body or --script-file.');
    return rule;
  };

  inRules
    .command('list')
    .description('The account\'s rules, of every platform or one.\nExample:\n  suntropy integrations rules list --provider odoo --fields id,label,enabled,objectType,trigger')
    .option('--provider <provider>', 'hubspot | odoo')
    .action(action(inRules, INTEGRATIONS.rulesList, (opts) => ({ provider: opts.provider })));

  inRules
    .command('capabilities')
    .description('What a platform\'s rules can listen to: object types, fields, filters, presets.\nExample:\n  suntropy integrations rules capabilities --provider hubspot')
    .option('--provider <provider>', 'hubspot | odoo')
    .action(action(inRules, INTEGRATIONS.rulesCapabilities, (opts) => ({ provider: opts.provider })));

  inRules
    .command('get <id>')
    .description('One rule with its script.\nExample:\n  suntropy integrations rules get 3')
    .action(action(inRules, INTEGRATIONS.ruleGet, (id: string) => ({ id })));

  inRules
    .command('create')
    .description(
      'Create a rule (disabled unless "enabled": true). Needs an account admin.\n' +
      'Example (Odoo products → inventory panels):\n' +
      '  suntropy integrations rules create --script-file producto-a-inventario.js --body \\\n' +
      '    \'{"provider":"odoo","label":"Paneles de Odoo","objectType":"product.product",\n' +
      '      "trigger":"createdOrUpdated","watchFields":["default_code","standard_price"],\n' +
      '      "filter":[["categ_id.name","ilike","Paneles"]],"readFields":["name","default_code","standard_price","product_properties"]}\'',
    )
    .option('--file <path>', 'JSON file with the rule')
    .option('--body <json>', 'The rule as inline JSON')
    .option('--script-file <path>', 'The .js file with the script (overrides "script")')
    .action(action(inRules, INTEGRATIONS.ruleCreate, (opts) => ({ rule: ruleInput(opts, true) })));

  inRules
    .command('update <id>')
    .description(
      'Change the fields given of a rule (the platform cannot change).\nExamples:\n' +
      '  suntropy integrations rules update 3 --body \'{"enabled":true}\'\n' +
      '  suntropy integrations rules update 3 --script-file producto-a-inventario.js',
    )
    .option('--file <path>', 'JSON file with the fields')
    .option('--body <json>', 'The fields as inline JSON')
    .option('--script-file <path>', 'A new script from a .js file')
    .action(action(inRules, INTEGRATIONS.ruleUpdate, (id: string, opts) => ({ id, rule: ruleInput(opts, false) })));

  inRules
    .command('delete <id>')
    .description('Delete a rule and what Suntropy created for it in the platform (what it did stays).\nExample:\n  suntropy integrations rules delete 3')
    .action(action(inRules, INTEGRATIONS.ruleDelete, (id: string) => ({ id })));

  inRules
    .command('run <id>')
    .description(
      'Run a rule now over one record of its platform, as if its event had arrived (even if\n' +
      'disabled). Its steps REALLY run. Returns the execution: script logs, result and each step.\n' +
      'Example:\n  suntropy integrations rules run 3 --object-id 31',
    )
    .requiredOption('--object-id <id>', 'The record id in the platform (HubSpot object id, Odoo record id)')
    .action(action(inRules, INTEGRATIONS.ruleRun, (id: string, opts) => ({ id, objectId: String(opts.objectId) })));

  inRules
    .command('executions <id>')
    .description('The latest runs of a rule (logs, result, steps).\nExample:\n  suntropy integrations rules executions 3 --status error')
    .option('--status <status>', 'ok | error | skipped')
    .option('--limit <n>', 'How many (1-100, default 20)', (v) => parseInt(v, 10))
    .action(action(inRules, INTEGRATIONS.ruleExecutions, (id: string, opts) => ({ id, limit: opts.limit, status: opts.status })));

  // --- links ---
  const links = integrations
    .command('links')
    .description('Links between a Suntropy record (study, user…) and a record of another platform.');

  links
    .command('list')
    .description(
      'Links of a batch of Suntropy records.\n' +
      'Example:\n' +
      '  suntropy integrations links list --entity-type solar-study --ids 6650f1c2a9b3e4d5f6a7b8c9,6650f1c2a9b3e4d5f6a7b8ca',
    )
    .requiredOption('--entity-type <type>', ENTITY_TYPE_HELP, entityTypeArg)
    .requiredOption('--ids <a,b>', 'Comma-separated ids of the Suntropy records')
    .action(action(links, INTEGRATIONS.linksList, (opts) => ({ entityType: opts.entityType, entityIds: opts.ids })));

  links
    .command('set')
    .description(
      'Record that a Suntropy record is a record of another platform (idempotent).\n' +
      'Example:\n' +
      '  suntropy integrations links set --provider hubspot --entity-type solar-study \\\n' +
      '    --entity-id 6650f1c2a9b3e4d5f6a7b8c9 --external-model deals --external-id 1234567 --external-label "Deal Ana"',
    )
    .requiredOption('--provider <id>', 'Platform: hubspot | odoo')
    .requiredOption('--entity-type <type>', ENTITY_TYPE_HELP, entityTypeArg)
    .requiredOption('--entity-id <id>', 'Id of the Suntropy record')
    .requiredOption('--external-model <model>', 'Object/model in the platform (deals, crm.lead…)')
    .requiredOption('--external-id <id>', 'Id of the record in the platform')
    .option('--external-label <text>', 'Readable name of the record in the platform')
    .action(
      action(links, INTEGRATIONS.linksSet, (opts) => ({
        provider: opts.provider,
        entityType: opts.entityType,
        entityId: opts.entityId,
        externalModel: opts.externalModel,
        externalId: opts.externalId,
        ...(opts.externalLabel !== undefined ? { externalLabel: opts.externalLabel } : {}),
      })),
    );

  links
    .command('delete <id>')
    .description('Forget one link (the records stay in both platforms).\nExample:\n  suntropy integrations links delete 42')
    .action(action(links, INTEGRATIONS.linksDelete, (id) => ({ id })));

  // --- hubspot ---
  const hubspot = integrations.command('hubspot').description('The account\'s HubSpot connection.');

  hubspot
    .command('get')
    .description('State of the HubSpot connection and its flows.\nExample:\n  suntropy integrations hubspot get')
    .action(action(hubspot, INTEGRATIONS.hubspotGet, () => undefined));

  hubspot
    .command('properties')
    .description(
      'Properties of a HubSpot object (name and label), to map fields in a webhook body.\n' +
      'Example:\n' +
      '  suntropy integrations hubspot properties --object deals --format human',
    )
    .requiredOption('--object <object>', `HubSpot object: ${HUBSPOT_OBJECTS.join(' | ')}`)
    .action(
      action(hubspot, INTEGRATIONS.hubspotProperties, (opts) => {
        if (!HUBSPOT_OBJECTS.includes(opts.object)) {
          throw new Error(`Invalid --object "${opts.object}". Use one of: ${HUBSPOT_OBJECTS.join(', ')}.`);
        }
        return { object: opts.object };
      }),
    );

  hubspot
    .command('flows')
    .description(
      'Switch the HubSpot → Suntropy flows on or off (admins only). contact-to-study creates a\n' +
      'study for each new HubSpot contact.\n' +
      'Example:\n' +
      '  suntropy integrations hubspot flows --contact-to-study on',
    )
    .requiredOption('--contact-to-study <on|off>', 'New contact in HubSpot → study in Suntropy')
    .action(action(hubspot, INTEGRATIONS.hubspotFlows, (opts) => ({ contactToStudy: onOff(opts.contactToStudy, '--contact-to-study') })));

  hubspot
    .command('request <path>')
    .description(
      'Call HubSpot\'s API (only /crm/… and /files/… paths). Prints { status, result } (HubSpot status and answer).\n' +
      REQUEST_NOTE +
      'Examples:\n' +
      '  suntropy integrations hubspot request /crm/v3/objects/contacts/123 --query properties=email,firstname\n' +
      '  suntropy integrations hubspot request /crm/v3/objects/deals/search --method POST \\\n' +
      '    --body \'{"filterGroups":[{"filters":[{"propertyName":"dealstage","operator":"EQ","value":"closedwon"}]}],"limit":5}\'',
    )
    .option('--method <method>', `HTTP method: ${HUBSPOT_METHODS.join(' | ')}`, 'GET')
    .option('--query <k=v>', 'Query parameter (repeatable)', collect)
    .option('--query-json <json>', 'Query parameters as a JSON object')
    .option('--body <json>', 'Request body as inline JSON')
    .option('--file <path>', 'Request body from a JSON file')
    .action(
      action(hubspot, INTEGRATIONS.hubspotRequest, (path: string, opts) => {
        const method = String(opts.method).toUpperCase();
        if (!HUBSPOT_METHODS.includes(method)) throw new Error(`Invalid --method "${opts.method}". Use one of: ${HUBSPOT_METHODS.join(', ')}.`);
        if (!/^\/(crm|files)\//.test(path)) throw new Error(`Only /crm/… and /files/… paths are allowed (got "${path}").`);
        assertTierAllows(hubspotTier(method, path), `A ${method} to HubSpot`);
        return { method, path, query: parseQuery(opts.query, opts.queryJson), body: optionalJson(opts) };
      }),
    );

  // --- hubspot rules (HubSpot → Suntropy with a script) ---
  const hsRules = hubspot
    .command('rules')
    .description(
      'HubSpot rules in their first shape; `suntropy integrations rules` is the same for every\n' +
      'platform. HubSpot → Suntropy rules with a script. When a contact or deal is created, or\n' +
      'lifecyclestage / hs_lead_status (contacts) or dealstage (deals) changes (optionally to one\n' +
      'value), Suntropy reads the record and runs the rule\'s script in an isolated sandbox with\n' +
      'NO network:\n' +
      '  module.exports = async (input) => { ... }   // input = { trigger, record, rule }\n' +
      'It returns { skip: "reason" } or { steps: [...] } (hubspot, odoo, study.create, link; see\n' +
      '`suntropy automations webhooks set-script --help`). Test with `rules run` before enabling.',
    );

  const ruleBody = (opts: { file?: string; body?: string; scriptFile?: string }, required: boolean) => {
    let rule: Record<string, any> = {};
    if (opts.file || opts.body) rule = readJsonObject(opts, 'rule');
    else if (required) throw new Error('Give the rule with --file <path> or --body \'<json>\'.');
    if (opts.scriptFile) rule.script = readFileSync(opts.scriptFile, 'utf-8');
    if (!Object.keys(rule).length) throw new Error('Nothing to change: give --file, --body or --script-file.');
    return rule;
  };

  hsRules
    .command('list')
    .description('The account\'s HubSpot rules.\nExample:\n  suntropy integrations hubspot rules list --fields id,label,enabled,trigger,propertyName')
    .action(action(hsRules, INTEGRATIONS.hubspotRulesList, () => undefined));

  hsRules
    .command('get <id>')
    .description('One rule with its script.\nExample:\n  suntropy integrations hubspot rules get 3')
    .action(action(hsRules, INTEGRATIONS.hubspotRuleGet, (id: string) => ({ id })));

  hsRules
    .command('create')
    .description(
      'Create a rule (disabled unless "enabled": true). Fields: label, enabled, objectType\n' +
      '(contacts | deals), trigger (creation | propertyChange), propertyName (lifecyclestage,\n' +
      'hs_lead_status, dealstage), propertyValue (internal value, optional), properties (to read),\n' +
      'associations (contacts, deals, companies), script. Needs an account admin.\n' +
      'Example:\n' +
      '  suntropy integrations hubspot rules create --script-file qualified.js --body \\\n' +
      '    \'{"label":"Qualified contact -> deal + study","objectType":"contacts","trigger":"propertyChange",\n' +
      '      "propertyName":"lifecyclestage","propertyValue":"476972010","properties":["firstname","lastname","zip"]}\'',
    )
    .option('--file <path>', 'JSON file with the rule')
    .option('--body <json>', 'The rule as inline JSON')
    .option('--script-file <path>', 'The .js file with the script (overrides "script")')
    .action(action(hsRules, INTEGRATIONS.hubspotRuleCreate, (opts) => ({ rule: ruleBody(opts, true) })));

  hsRules
    .command('update <id>')
    .description(
      'Change the fields given of a rule.\nExamples:\n' +
      '  suntropy integrations hubspot rules update 3 --body \'{"enabled":true}\'\n' +
      '  suntropy integrations hubspot rules update 3 --script-file qualified.js',
    )
    .option('--file <path>', 'JSON file with the fields')
    .option('--body <json>', 'The fields as inline JSON')
    .option('--script-file <path>', 'A new script from a .js file')
    .action(action(hsRules, INTEGRATIONS.hubspotRuleUpdate, (id: string, opts) => ({ id, rule: ruleBody(opts, false) })));

  hsRules
    .command('delete <id>')
    .description('Delete a rule (what it already did stays).\nExample:\n  suntropy integrations hubspot rules delete 3')
    .action(action(hsRules, INTEGRATIONS.hubspotRuleDelete, (id: string) => ({ id })));

  hsRules
    .command('run <id>')
    .description(
      'Run a rule now over one HubSpot record, as if its event had arrived (even if disabled).\n' +
      'Its steps REALLY run. Returns the execution: script logs, result and each step.\n' +
      'Example:\n  suntropy integrations hubspot rules run 3 --object-id 123456',
    )
    .requiredOption('--object-id <id>', 'The HubSpot record id (contact or deal)')
    .action(action(hsRules, INTEGRATIONS.hubspotRuleRun, (id: string, opts) => ({ id, objectId: String(opts.objectId) })));

  hsRules
    .command('executions <id>')
    .description('The latest runs of a rule (logs, result, steps).\nExample:\n  suntropy integrations hubspot rules executions 3 --status error')
    .option('--status <status>', 'ok | error | skipped')
    .option('--limit <n>', 'How many (1-100, default 20)', (v) => parseInt(v, 10))
    .action(action(hsRules, INTEGRATIONS.hubspotRuleExecutions, (id: string, opts) => ({ id, limit: opts.limit, status: opts.status })));

  // --- odoo ---
  const odoo = integrations.command('odoo').description('The account\'s Odoo connection and its webhook rules.');

  odoo
    .command('get')
    .description('State of the Odoo connection (never the API key).\nExample:\n  suntropy integrations odoo get')
    .action(action(odoo, INTEGRATIONS.odooGet, () => undefined));

  odoo
    .command('fields')
    .description(
      'Fields of an Odoo model (name and label), to map fields in a webhook body.\n' +
      'Example:\n' +
      '  suntropy integrations odoo fields --model crm.lead --format human',
    )
    .requiredOption('--model <model>', 'Odoo model (e.g. crm.lead, res.partner, sale.order)')
    .action(action(odoo, INTEGRATIONS.odooFields, (opts) => ({ model: opts.model })));

  odoo
    .command('request <model> <method>')
    .description(
      'Call an Odoo model method (JSON-2 API). Prints { result } (Odoo answer). --body holds the named\n' +
      'arguments (domain, fields, limit, ids, vals…).\n' +
      REQUEST_NOTE +
      'Examples:\n' +
      '  suntropy integrations odoo request res.partner search_read \\\n' +
      '    --body \'{"domain":[["email","=","x@y.z"]],"fields":["name","email"],"limit":5}\'\n' +
      '  suntropy integrations odoo request crm.lead search_count --body \'{"domain":[["type","=","lead"]]}\'',
    )
    .option('--body <json>', 'Named arguments as inline JSON object')
    .option('--file <path>', 'Named arguments from a JSON file')
    .action(
      action(odoo, INTEGRATIONS.odooRequest, (model: string, method: string, opts) => {
        const body = optionalJson(opts);
        if (body !== undefined && (!body || typeof body !== 'object' || Array.isArray(body))) {
          throw new Error('The Odoo body must be a JSON object of named arguments.');
        }
        assertTierAllows(odooTier(method), `Odoo ${model}.${method}`);
        return { model, method, body: body as Record<string, any> | undefined };
      }),
    );

  odoo
    .command('flows')
    .description(
      'Show or switch the Odoo → Suntropy flows (switching: admins only). Without flags it\n' +
      'only shows them. Switching a flow on creates a rule in the account\'s Odoo ("on create"\n' +
      'of a contact / CRM lead) that notifies Suntropy, which creates a solar study with\n' +
      'referenceId + integrationSource, linked to the Odoo record; switching it off removes\n' +
      'the rule. Each study created is API usage billed to the account.\n' +
      'Examples:\n' +
      '  suntropy integrations odoo flows\n' +
      '  suntropy integrations odoo flows --lead-to-study on --partner-to-study off',
    )
    .option('--partner-to-study <on|off>', 'New contact (res.partner) in Odoo → study in Suntropy')
    .option('--lead-to-study <on|off>', 'New CRM lead (crm.lead) in Odoo → study in Suntropy')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(odoo);
        const patch: { partnerToStudy?: boolean; leadToStudy?: boolean } = {};
        if (opts.partnerToStudy !== undefined) patch.partnerToStudy = onOff(opts.partnerToStudy, '--partner-to-study');
        if (opts.leadToStudy !== undefined) patch.leadToStudy = onOff(opts.leadToStudy, '--lead-to-study');
        if (!Object.keys(patch).length) {
          output(await invoke(INTEGRATIONS.odooFlowsGet, global, undefined), global);
          return;
        }
        assertTierAllows('write', 'Switching Odoo flows');
        output(await invoke(INTEGRATIONS.odooFlowsSet, global, patch), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  const rules = odoo.command('rules').description('Webhook rules set up inside Odoo that call Suntropy.');

  rules
    .command('list')
    .description('Webhook rules in Odoo, with a direct link to each.\nExample:\n  suntropy integrations odoo rules list')
    .action(action(rules, INTEGRATIONS.odooRules, () => undefined));

  rules
    .command('set <id>')
    .description(
      'Pause/resume an Odoo webhook rule or change its description (admins only).\n' +
      'Examples:\n' +
      '  suntropy integrations odoo rules set 31 --active off\n' +
      '  suntropy integrations odoo rules set 31 --description "New leads → Suntropy studies"',
    )
    .option('--active <on|off>', 'Turn the rule on or off')
    .option('--description <text>', 'Plain-text description of the rule (max 2000 chars)')
    .action(
      action(rules, INTEGRATIONS.odooRuleUpdate, (id, opts) => {
        if (opts.active === undefined && opts.description === undefined) {
          throw new Error('Nothing to change: give --active <on|off> and/or --description <text>.');
        }
        return {
          id,
          ...(opts.active !== undefined ? { active: onOff(opts.active, '--active') } : {}),
          ...(opts.description !== undefined ? { description: opts.description } : {}),
        };
      }),
    );

  rules
    .command('delete <id>')
    .description('Delete a webhook rule in Odoo (admins only).\nExample:\n  suntropy integrations odoo rules delete 31')
    .action(action(rules, INTEGRATIONS.odooRuleDelete, (id) => ({ id })));
}
