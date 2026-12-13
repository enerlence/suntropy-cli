import { readFileSync } from 'fs';
import { Command } from 'commander';
import { handleApiError } from '../../client.js';
import { invoke } from '../../api/core.js';
import { AUTOMATIONS } from '../../api/ops/automations.js';
import { output, outputError, type OutputOptions } from '../../output.js';

export function getGlobalOpts(cmd: Command): OutputOptions & Record<string, unknown> {
  let root = cmd;
  while (root.parent) root = root.parent;
  return root.opts() as any;
}

/** A JSON object from `--file <path>` or `--body '<json>'` (exactly one of them). */
export function readJsonObject(opts: { file?: string; body?: string }, what: string): Record<string, any> {
  if (!!opts.file === !!opts.body) throw new Error(`Give the ${what} with --file <path> or --body '<json>' (one of them).`);
  const text = opts.file ? readFileSync(opts.file, 'utf-8') : opts.body!;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`The ${what} is not valid JSON: ${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`The ${what} must be a JSON object.`);
  return parsed as Record<string, any>;
}

const WEBHOOK_EXAMPLE =
  '{"label":"Won study -> HubSpot deal","eventType":"WON_SOLAR_STUDY_STATE","httpVerb":"POST",\n' +
  '   "bodyFormat":"json","enabled":true,"url":"https://api.hubapi.com/crm/v3/objects/deals",\n' +
  '   "bodyJson":"{\\"properties\\":{\\"dealname\\":\\"Won: ${name}\\",\\"amount\\":\\"&{?TPVP(2)}\\"}}",\n' +
  '   "webhookConfig":{"useIntegrationConnection":"hubspot"}}';

export function registerAutomationsCommands(program: Command): void {
  const automations = program
    .command('automations')
    .description(
      'Automations: webhooks Suntropy calls when an event happens (a study is created, won…),\n' +
      'including flows into HubSpot or Odoo through the account\'s integration connection.\n' +
      'Start with `suntropy automations catalog` to see events, placeholders and formulas.',
    );

  automations
    .command('catalog')
    .description(
      'Events a webhook can listen to, the ${placeholders} each one carries, the &{FORMULAS}\n' +
      'and the template syntax.\n' +
      'Example:\n' +
      '  suntropy automations catalog --fields eventTypes',
    )
    .action(async () => {
      try {
        const global = getGlobalOpts(automations);
        output(await invoke(AUTOMATIONS.catalog, global, undefined), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  const webhooks = automations.command('webhooks').description('Webhooks of the account: list, get, create, update, delete and run.');

  webhooks
    .command('list')
    .description('List the webhooks of the account.\nExample:\n  suntropy automations webhooks list --fields idWebhook,label,eventType,enabled')
    .action(async () => {
      try {
        const global = getGlobalOpts(webhooks);
        output(await invoke(AUTOMATIONS.list, global, undefined), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  webhooks
    .command('get <id>')
    .description('Get one webhook with its config.\nExample:\n  suntropy automations webhooks get 12')
    .action(async (id) => {
      try {
        const global = getGlobalOpts(webhooks);
        output(await invoke(AUTOMATIONS.get, global, { id }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  webhooks
    .command('create')
    .description(
      'Create a webhook from a JSON object. Fields: label, description, eventType, httpVerb,\n' +
      'url, bodyFormat ("json"), bodyJson (the body as a JSON *string*, with ${placeholders}\n' +
      'and &{FORMULAS}), enabled, webhookConfig { useIntegrationConnection, requireReferenceId }.\n' +
      'NEVER put tokens or API keys in the headers: to call HubSpot or Odoo set\n' +
      '"webhookConfig": { "useIntegrationConnection": "hubspot" | "odoo" } and Suntropy adds\n' +
      'the account\'s stored credentials itself.\n' +
      'Examples:\n' +
      '  suntropy automations webhooks create --file webhook.json\n' +
      `  suntropy automations webhooks create --body '${WEBHOOK_EXAMPLE}'`,
    )
    .option('--file <path>', 'JSON file with the webhook')
    .option('--body <json>', 'The webhook as inline JSON')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(webhooks);
        const webhook = readJsonObject(opts, 'webhook');
        output(await invoke(AUTOMATIONS.create, global, { webhook }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  webhooks
    .command('update <id>')
    .description(
      'Replace a webhook with a JSON object (same fields as `create`; get it first and edit it).\n' +
      'Example:\n' +
      '  suntropy automations webhooks get 12 > w.json   # edit w.json\n' +
      '  suntropy automations webhooks update 12 --file w.json',
    )
    .option('--file <path>', 'JSON file with the webhook')
    .option('--body <json>', 'The webhook as inline JSON')
    .action(async (id, opts) => {
      try {
        const global = getGlobalOpts(webhooks);
        const webhook = readJsonObject(opts, 'webhook');
        output(await invoke(AUTOMATIONS.update, global, { id, webhook }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  webhooks
    .command('delete <id>')
    .description('Delete a webhook.\nExample:\n  suntropy automations webhooks delete 12')
    .action(async (id) => {
      try {
        const global = getGlobalOpts(webhooks);
        output(await invoke(AUTOMATIONS.delete, global, { id }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  webhooks
    .command('run <id>')
    .description(
      'Fire a webhook now (it really calls the URL), with a study or raw data as the event payload.\n' +
      'Useful to test a flow end to end.\n' +
      'Examples:\n' +
      '  suntropy automations webhooks run 12 --study 6650f1c2a9b3e4d5f6a7b8c9\n' +
      '  suntropy automations webhooks run 12 --data \'{"email":"ana@example.com","name":"Ana"}\'',
    )
    .option('--study <studyId>', 'Study _id to use as the payload')
    .option('--data <json>', 'Raw JSON object to use as the payload')
    .action(async (id, opts) => {
      try {
        const global = getGlobalOpts(webhooks);
        if (!!opts.study === !!opts.data) throw new Error('Give either --study <studyId> or --data \'<json>\'.');
        let data: Record<string, any> | undefined;
        if (opts.data) data = readJsonObject({ body: opts.data }, '--data payload');
        output(await invoke(AUTOMATIONS.run, global, { id, studyId: opts.study, data }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  webhooks
    .command('executions <id>')
    .description(
      'The latest runs of a webhook, newest first: status (ok, error, skipped), HTTP code,\n' +
      'duration, what was called, the error and the answer (cut, secrets masked). For webhooks\n' +
      'with a script, also its console lines, what it returned and each step.\n' +
      'The way to find out why a flow failed.\n' +
      'Examples:\n' +
      '  suntropy automations webhooks executions 12 --status error --limit 5\n' +
      '  suntropy automations webhooks execution 12 3456',
    )
    .option('--status <status>', 'ok | error | skipped')
    .option('--limit <n>', 'How many (1-100, default 20)', (v) => parseInt(v, 10))
    .action(async (id, opts) => {
      try {
        const global = getGlobalOpts(webhooks);
        output(await invoke(AUTOMATIONS.executions, global, { id, limit: opts.limit, status: opts.status }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  webhooks
    .command('execution <id> <executionId>')
    .description('One run of a webhook with everything recorded about it.\nExample:\n  suntropy automations webhooks execution 12 3456')
    .action(async (id, executionId) => {
      try {
        const global = getGlobalOpts(webhooks);
        output(await invoke(AUTOMATIONS.execution, global, { id, executionId }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  webhooks
    .command('set-script <id>')
    .description(
      'Give a webhook a JavaScript script (or take it away with --clear). The script runs in an\n' +
      'isolated sandbox with NO network before the call:\n' +
      '  module.exports = async (input) => { ... }   // input = { eventType, data, hasPdf, webhook, body }\n' +
      '  (body = the webhook\'s bodyJson template with its ${…} and &{…} already filled in)\n' +
      'and returns one of:\n' +
      '  { skip: "reason" }        do nothing (recorded with the reason)\n' +
      '  { body: {...} }           send this body to the webhook\'s URL\n' +
      '  { steps: [...] }          Suntropy runs these steps with the stored connections:\n' +
      '    { id, type: "hubspot", method, path, query?, body? }      (/crm/vN/... or /files/vN/...)\n' +
      '    { id, type: "odoo", model, method, body }\n' +
      '    { id, type: "study.create", study: {...}, simple?, stateId? }  (a solar study, billed as API use;\n' +
      '        simple: true = the quick form, stateId = the study state it starts in)\n' +
      '    { id, type: "hubspot.file", fileName, folderPath?, source: "event" }  (the event\'s PDF;\n' +
      '        needs webhookConfig.includePdfBase64)\n' +
      '    { type: "link", provider, entityType, entityId, externalModel, externalId }\n' +
      '  A step reads an earlier one with "{{steps.<id>.<path>}}" (e.g. "{{steps.deal.id}}").\n' +
      '  console.log lines are kept in the execution. Credentials never reach the script.\n' +
      'Examples:\n' +
      '  suntropy automations webhooks set-script 12 --file sync-deal.js\n' +
      '  suntropy automations webhooks set-script 12 --clear',
    )
    .option('--file <path>', 'The .js file')
    .option('--clear', 'Remove the script (back to the body template)')
    .action(async (id, opts) => {
      try {
        const global = getGlobalOpts(webhooks);
        if (!!opts.file === !!opts.clear) throw new Error('Give --file <path> or --clear.');
        const script = opts.clear ? null : readFileSync(opts.file, 'utf-8');
        if (script !== null && !script.trim()) throw new Error('The script file is empty.');
        output(await invoke(AUTOMATIONS.update, global, { id, webhook: { webhookConfig: { script } } }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });
}
