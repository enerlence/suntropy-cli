import { Command } from 'commander';
import { output, outputError } from '../../output.js';
import {
  call,
  getGlobalOpts,
  parseId,
  parseIntOption,
  readJsonArg,
  satvoltClient,
  satvoltError,
} from './api.js';
import { collect, parseLimitPairs } from './campaigns.js';
import { PARCELS_HELP, addParcelOptions, applyParcelFields, warnIfParcelsIgnored } from './parcels.js';
import { parseColumns } from './export-tables.js';

/** --execution-mode, --sectors-in-flight and --limit, shared by create and patch. */
function deliveryFields(opts: Record<string, any>, body: Record<string, unknown>): void {
  if (opts.executionMode !== undefined) {
    if (!['sectors', 'full'].includes(opts.executionMode)) throw new Error('--execution-mode must be sectors or full');
    body.executionMode = opts.executionMode;
  }
  if (opts.sectorsInFlight !== undefined) {
    body.sectorsInFlight = parseIntOption(opts.sectorsInFlight, '--sectors-in-flight');
  }
  if (opts.leadBatchSize !== undefined) {
    body.leadBatchSize = parseIntOption(opts.leadBatchSize, '--lead-batch-size');
  }
  if (opts.limit?.length) {
    const limits = parseLimitPairs(opts.limit);
    if (Object.values(limits).some((v) => v === null)) throw new Error('Use --no-limits to remove the goals of a template');
    body.limits = limits;
  }
  if (opts.limits === false) body.limits = null;
}

const TEMPLATE_LIST_FIELDS =
  'id,name,description,steps,leadSource,businessGroups,searchQuery,maxLeads,executionMode,limits,sourceCampaignId,exportTablesSource';

const splitList = (value: string) => value.split(',').map((s) => s.trim()).filter(Boolean);
const templatePath = (idOrName: string) => `/campaign-templates/${encodeURIComponent(idOrName)}`;

/**
 * `satvolt templates`: reusable campaign configuration (pipeline steps, business
 * groups, description, search query and lead limit) without name or area.
 */
export function registerSatvoltTemplateCommands(satvolt: Command): void {
  const templates = satvolt
    .command('templates')
    .summary('Campaign templates: reuse a pipeline for probes, final campaigns or new areas.')
    .description(
      'Campaign templates keep everything that defines a campaign except its name and area:\n' +
        'pipeline steps (with their uids), business groups, configuration description, search\n' +
        'query, lead limit, lead source (Maps businesses or cadastral parcels, with the\n' +
        'parcel filters) and export tables (see `templates tables`). Reference them by id or\n' +
        'by exact name.\n' +
        'Typical flow:\n' +
        '  satvolt templates create --name "Greenvolt industria" --from-campaign 62\n' +
        '  satvolt campaigns create --name "Sonda Elche" --template "Greenvolt industria" \\\n' +
        '    --circle 38.29,-0.61 --radius 3000 --max-leads 50',
    );

  templates
    .command('list')
    .description('List the campaign templates of your company.')
    .option('--search <text>', 'Filter by name')
    .action(async (opts) => {
      const global = getGlobalOpts(templates);
      try {
        const data = await call<any[]>(satvoltClient(global), 'get', '/campaign-templates', {
          params: { search: opts.search },
        });
        if (global.format === 'human' && !global.fields) {
          output(
            data.map((t) => ({ ...t, steps: t.steps.map((s: any) => s.action).join(' → '), businessGroups: t.businessGroups.join(','), tags: (t.tags ?? []).join(',') })),
            { ...global, fields: TEMPLATE_LIST_FIELDS },
          );
          return;
        }
        output(data, global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  templates
    .command('get <idOrName>')
    .description('Template detail, with its full steps and config.')
    .action(async (idOrName) => {
      const global = getGlobalOpts(templates);
      try {
        output(await call(satvoltClient(global), 'get', templatePath(idOrName)), global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  templates
    .command('create')
    .summary('Create a template from a campaign or from JSON steps.')
    .description(
      'Create a template from a campaign (--from-campaign) or from JSON steps.\n' +
        'With --from-campaign the template also keeps the export tables of the campaign\n' +
        '(without internal columns); campaigns created from it are born with them.\n' +
        'Steps are LEAD steps, validated like `campaigns create` (defaults filled, missing\n' +
        'dependencies added). Business groups default to "businesses".\n' +
        'Examples:\n' +
        '  suntropy satvolt templates create --name "Greenvolt industria" --from-campaign 62\n' +
        '  suntropy satvolt templates create --name "Sonda 5 km" --from-campaign 62 --tags sonda\n' +
        '  suntropy satvolt templates create --name "Solo tejados" --steps \'[{"action":"FIND_ROOFTOP"}]\' --max-leads 100\n' +
        '  suntropy satvolt templates create --data @template.json\n' +
        '  suntropy satvolt templates create --name "Piscinas" --steps @geo-pools.json \\\n' +
        '    --parcel-classes urban --parcel-uses residential\n\n' +
        PARCELS_HELP +
        '  With --from-campaign the template keeps the lead source of that campaign.',
    )
    .option('--name <name>', 'Template name (unique in your company)')
    .option('--description <text>', 'What the template is for')
    .option('--from-campaign <id>', 'Copy the configuration of this Maps campaign')
    .option('--steps <json>', 'LEAD steps as JSON array, @file or -')
    .option('--business-groups <ids>', 'Comma-separated business group ids')
    .option('--configuration-description <text>', 'Natural language description copied to campaigns')
    .option('--search-query <text>', 'Places text search query')
    .option('--max-leads <n>', 'Default lead limit of campaigns created from it')
    .option('--execution-mode <mode>', 'sectors or full for campaigns created from it (default: sectors)')
    .option('--sectors-in-flight <n>', 'Sectors mode: sectors in progress at a time (1-20)')
    .option('--lead-batch-size <n>', 'Sectors mode: leads of a sector in the pipeline at a time (1-500)')
    .option('--limit <key=value>', 'Goal for campaigns created from it (repeatable). See: satvolt catalog campaign-limits', collect)
    .option('--tags <list>', 'Comma-separated tags inherited by campaigns created from it (e.g. sonda). With --from-campaign, default: the tags of that campaign')
    .option('--data <json>', 'Full request body (JSON, @file or -); flags override its fields');
  addParcelOptions(templates.commands[templates.commands.length - 1])
    .action(async (opts) => {
      const global = getGlobalOpts(templates);
      try {
        const body: Record<string, unknown> = opts.data ? readJsonArg(opts.data, '--data') : {};
        const parcelMode = applyParcelFields(opts, body);
        if (opts.name) body.name = opts.name;
        if (opts.description !== undefined) body.description = opts.description;
        if (opts.fromCampaign) body.fromCampaignId = parseId(opts.fromCampaign, '--from-campaign');
        if (opts.steps) body.steps = readJsonArg(opts.steps, '--steps');
        if (opts.businessGroups) body.businessGroups = splitList(opts.businessGroups);
        if (opts.configurationDescription !== undefined) body.configurationDescription = opts.configurationDescription;
        if (opts.searchQuery) body.searchQuery = opts.searchQuery;
        if (opts.maxLeads !== undefined) body.maxLeads = parseIntOption(opts.maxLeads, '--max-leads');
        if (opts.tags !== undefined) body.tags = splitList(opts.tags);
        deliveryFields(opts, body);
        if (!body.name) throw new Error('--name is required');
        if (body.fromCampaignId === undefined && body.steps === undefined) {
          throw new Error('Pass --from-campaign <id> or --steps <json>');
        }
        const data = await call(satvoltClient(global), 'post', '/campaign-templates', { data: body });
        if (parcelMode) warnIfParcelsIgnored(data?.leadSource, 'the template keeps searching Google Maps businesses');
        output(data, global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  templates
    .command('update <idOrName>')
    .summary('Replace a whole template (PUT).')
    .description(
      'Replace a template (PUT). The body is the whole template: steps are required and\n' +
        'omitted fields are cleared, except exportTables and tags (omitted keeps them; [] removes them).\n' +
        'Tip: `templates get <id> --save t.json`, edit, update.',
    )
    .requiredOption('--data <json>', 'Template body (JSON, @file or -)')
    .action(async (idOrName, opts) => {
      const global = getGlobalOpts(templates);
      try {
        output(
          await call(satvoltClient(global), 'put', templatePath(idOrName), { data: readJsonArg(opts.data, '--data') }),
          global,
        );
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  templates
    .command('patch <idOrName>')
    .summary('Change some fields or steps of a template.')
    .description(
      'Change some fields of a template. --steps takes step patches by uid, like\n' +
        '`config patch`: {uid, config} merges (null resets a key to its default),\n' +
        '{uid, remove: true} deletes, {action, config} without uid adds a step.\n' +
        'Examples:\n' +
        '  suntropy satvolt templates patch "Greenvolt industria" --max-leads 500\n' +
        '  suntropy satvolt templates patch "Informe completo Greenvolt" --tags completo\n' +
        '  suntropy satvolt templates patch "Greenvolt industria" --no-max-leads --business-groups businesses\n' +
        '  suntropy satvolt templates patch <id> --steps \'[{"uid":"8771dae3f9637027","config":{"tariffTemplate":"6.1TD"}}]\'\n' +
        '  suntropy satvolt templates patch "Piscinas" --parcel-min-area 500\n' +
        '  suntropy satvolt templates patch "Piscinas" --lead-source google_places\n\n' +
        PARCELS_HELP,
    )
    .option('--name <name>', 'Rename the template')
    .option('--description <text>', 'New description')
    .option('--steps <json>', 'Step patches as JSON array, @file or -')
    .option('--business-groups <ids>', 'Comma-separated business group ids (empty string: no filter)')
    .option('--configuration-description <text>', 'Natural language description copied to campaigns')
    .option('--search-query <text>', 'Places text search query (empty string removes it)')
    .option('--max-leads <n>', 'Default lead limit')
    .option('--no-max-leads', 'Remove the default lead limit')
    .option('--execution-mode <mode>', 'sectors or full for campaigns created from it')
    .option('--sectors-in-flight <n>', 'Sectors mode: sectors in progress at a time (1-20)')
    .option('--lead-batch-size <n>', 'Sectors mode: leads of a sector in the pipeline at a time (1-500)')
    .option('--limit <key=value>', 'Goals (repeatable); replaces all the goals of the template', collect)
    .option('--no-limits', 'Remove the goals of the template')
    .option('--tags <list>', 'Comma-separated tags; replaces all the tags of the template (empty string removes them)')
    .option('--data <json>', 'Patch body (JSON, @file or -); flags override its fields');
  addParcelOptions(templates.commands[templates.commands.length - 1], { clearable: true })
    .action(async (idOrName, opts) => {
      const global = getGlobalOpts(templates);
      try {
        const body: Record<string, unknown> = opts.data ? readJsonArg(opts.data, '--data') : {};
        const parcelMode = applyParcelFields(opts, body);
        if (opts.name) body.name = opts.name;
        if (opts.description !== undefined) body.description = opts.description;
        if (opts.steps) body.steps = readJsonArg(opts.steps, '--steps');
        if (opts.businessGroups !== undefined) body.businessGroups = splitList(opts.businessGroups);
        if (opts.configurationDescription !== undefined) body.configurationDescription = opts.configurationDescription;
        if (opts.searchQuery !== undefined) body.searchQuery = opts.searchQuery === '' ? null : opts.searchQuery;
        // commander: --max-leads <n> sets a string, --no-max-leads sets false.
        if (opts.maxLeads === false) body.maxLeads = null;
        else if (opts.maxLeads !== undefined && opts.maxLeads !== true) body.maxLeads = parseIntOption(opts.maxLeads, '--max-leads');
        if (opts.tags !== undefined) body.tags = splitList(opts.tags);
        deliveryFields(opts, body);
        if (Object.keys(body).length === 0) throw new Error('Nothing to change: pass at least one option');
        const data = await call(satvoltClient(global), 'patch', templatePath(idOrName), { data: body });
        if (parcelMode) warnIfParcelsIgnored(data?.leadSource, 'the template keeps searching Google Maps businesses');
        output(data, global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  templates
    .command('delete <idOrName>')
    .description('Delete a template. Campaigns created from it are not affected.')
    .option('--yes', 'Confirm the deletion (required)')
    .action(async (idOrName, opts) => {
      const global = getGlobalOpts(templates);
      try {
        if (!opts.yes) throw new Error('Re-run with --yes to delete the template.');
        output(await call(satvoltClient(global), 'delete', templatePath(idOrName)), global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  registerTemplateTableCommands(templates);
}

/** Path of a table of a template, by name. */
const tablePath = (idOrName: string, table?: string) =>
  `${templatePath(idOrName)}/export-tables${table !== undefined ? `/${encodeURIComponent(table)}` : ''}`;

/** Prints the tables of a template, with columns counted in human format. */
function outputTables(data: any, global: ReturnType<typeof getGlobalOpts>): void {
  if (global.format === 'human' && !global.fields) {
    const { exportTables = [], warnings = [], ...rest } = data ?? {};
    output(
      {
        ...rest,
        exportTables: exportTables.map((t: any) => `${t.name} (${t.columns?.length ?? 0} columns)`).join(', ') || '-',
        ...(warnings.length ? { warnings } : {}),
      },
      global,
    );
    return;
  }
  output(data, global);
}

/**
 * `satvolt templates tables`: export tables carried by a template. Campaigns created
 * from the template are born with them instead of copying those of its source campaign.
 */
function registerTemplateTableCommands(templates: Command): void {
  const tables = templates
    .command('tables')
    .summary('Export tables that campaigns created from the template are born with.')
    .description(
      'Export tables carried by a template (name, description, columns), referenced by name.\n' +
        'A campaign created from the template gets these tables; a template without tables\n' +
        'copies those of its source campaign. `exportTablesSource` says which applies:\n' +
        'template | sourceCampaign | none. Columns are validated like campaign export tables\n' +
        '(same paths, types and formats; internal columns are rejected).\n' +
        'Examples:\n' +
        '  suntropy satvolt templates tables list "Greenvolt completo"\n' +
        '  suntropy satvolt templates tables from-campaign "Greenvolt completo" 93\n' +
        '  suntropy satvolt templates tables add "Greenvolt completo" --name CRM \\\n' +
        '    --columns "Empresa=lead.commercialName;Consumo kWh=fullData.consumptionEstimate.attributableKwh:number"\n' +
        '  suntropy satvolt templates tables set "Greenvolt completo" CRM --columns @columns.json\n' +
        '  suntropy satvolt templates tables remove "Greenvolt completo" CRM\n' +
        '  suntropy satvolt templates tables replace "Greenvolt completo" --data @tables.json   ([] removes all)',
    );

  tables
    .command('list <idOrName>')
    .description('Export tables of a template and where new campaigns take their tables from.')
    .action(async (idOrName) => {
      const global = getGlobalOpts(tables);
      try {
        outputTables(await call(satvoltClient(global), 'get', tablePath(idOrName)), global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  tables
    .command('from-campaign <idOrName> <campaignId>')
    .description(
      'Replace the tables of the template with those of a campaign of yours (internal columns\n' +
        'are left out). Columns pointing to steps the template does not have come back in warnings.',
    )
    .action(async (idOrName, campaignId) => {
      const global = getGlobalOpts(tables);
      try {
        const path = `${tablePath(idOrName)}/from-campaign/${parseId(campaignId, 'campaignId')}`;
        outputTables(await call(satvoltClient(global), 'post', path), global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  tables
    .command('add <idOrName>')
    .description('Add a table to the template. Columns: "Label=path[:type];..." or a JSON array, as in `export-tables create`.')
    .option('--name <name>', 'Table name (unique in the template)')
    .option('--description <text>', 'Description')
    .option('--columns <spec>', '"Label=path[:type];..." or JSON array, @file or -')
    .option('--data <json>', 'Full body { name, description?, columns } as JSON, @file or -; flags override its fields')
    .action(async (idOrName, opts) => {
      const global = getGlobalOpts(tables);
      try {
        const body: Record<string, unknown> = opts.data ? readJsonArg(opts.data, '--data') : {};
        if (opts.name) body.name = opts.name;
        if (opts.description) body.description = opts.description;
        if (opts.columns) body.columns = parseColumns(opts.columns);
        if (!body.name) throw new Error('--name is required');
        if (!Array.isArray(body.columns) || body.columns.length === 0) throw new Error('--columns is required');
        outputTables(await call(satvoltClient(global), 'post', tablePath(idOrName), { data: body }), global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  tables
    .command('set <idOrName> <table>')
    .description('Rename a table, change its description or replace its whole column list.')
    .option('--name <name>', 'New name')
    .option('--description <text>', 'New description (empty string removes it)')
    .option('--columns <spec>', 'Whole column list: "Label=path[:type];..." or JSON array, @file or -')
    .action(async (idOrName, table, opts) => {
      const global = getGlobalOpts(tables);
      try {
        const body: Record<string, unknown> = {};
        if (opts.name) body.name = opts.name;
        if (opts.description !== undefined) body.description = opts.description === '' ? null : opts.description;
        if (opts.columns) body.columns = parseColumns(opts.columns);
        if (Object.keys(body).length === 0) throw new Error('Nothing to change: pass --name, --description or --columns');
        outputTables(await call(satvoltClient(global), 'patch', tablePath(idOrName, table), { data: body }), global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  tables
    .command('remove <idOrName> <table>')
    .description('Remove a table from the template. Without tables, new campaigns copy those of the source campaign.')
    .action(async (idOrName, table) => {
      const global = getGlobalOpts(tables);
      try {
        outputTables(await call(satvoltClient(global), 'delete', tablePath(idOrName, table)), global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });

  tables
    .command('replace <idOrName>')
    .description('Replace all the tables: --data is [{ name, description?, columns }] (or { exportTables }); [] removes them.')
    .requiredOption('--data <json>', 'Tables as JSON, @file or -')
    .action(async (idOrName, opts) => {
      const global = getGlobalOpts(tables);
      try {
        const parsed = readJsonArg(opts.data, '--data');
        const exportTables = Array.isArray(parsed) ? parsed : parsed?.exportTables;
        if (!Array.isArray(exportTables)) throw new Error('--data must be an array of tables or { "exportTables": [...] }');
        outputTables(await call(satvoltClient(global), 'put', tablePath(idOrName), { data: { exportTables } }), global);
      } catch (err) {
        outputError(satvoltError(err));
      }
    });
}
