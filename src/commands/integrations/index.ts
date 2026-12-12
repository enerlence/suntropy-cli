import { Command } from 'commander';
import { handleApiError } from '../../client.js';
import { invoke, type Operation } from '../../api/core.js';
import { INTEGRATIONS } from '../../api/ops/automations.js';
import { output, outputError } from '../../output.js';
import { getGlobalOpts } from '../automations/index.js';

/** `on`/`off` (also true/false, yes/no, 1/0) as a boolean. */
export function onOff(value: string, flag: string): boolean {
  const v = String(value).trim().toLowerCase();
  if (['on', 'true', 'yes', '1'].includes(v)) return true;
  if (['off', 'false', 'no', '0'].includes(v)) return false;
  throw new Error(`Invalid ${flag} "${value}". Use on or off.`);
}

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

  // --- links ---
  const links = integrations
    .command('links')
    .description('Links between a Suntropy record (study, user…) and a record of another platform.');

  links
    .command('list')
    .description(
      'Links of a batch of Suntropy records.\n' +
      'Example:\n' +
      '  suntropy integrations links list --entity-type solarStudy --ids 6650f1c2a9b3e4d5f6a7b8c9,6650f1c2a9b3e4d5f6a7b8ca',
    )
    .requiredOption('--entity-type <type>', 'Type of the Suntropy records (e.g. solarStudy)')
    .requiredOption('--ids <a,b>', 'Comma-separated ids of the Suntropy records')
    .action(action(links, INTEGRATIONS.linksList, (opts) => ({ entityType: opts.entityType, entityIds: opts.ids })));

  links
    .command('set')
    .description(
      'Record that a Suntropy record is a record of another platform (idempotent).\n' +
      'Example:\n' +
      '  suntropy integrations links set --provider hubspot --entity-type solarStudy \\\n' +
      '    --entity-id 6650f1c2a9b3e4d5f6a7b8c9 --external-model deals --external-id 1234567 --external-label "Deal Ana"',
    )
    .requiredOption('--provider <id>', 'Platform: hubspot | odoo')
    .requiredOption('--entity-type <type>', 'Type of the Suntropy record (e.g. solarStudy)')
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
