import { Command, InvalidArgumentError } from 'commander';
import { handleApiError } from '../../client.js';
import { output, outputError, outputPaginated } from '../../output.js';
import { invoke } from '../../api/core.js';
import { CATALOG, CATALOG_MAX_LIMIT, CATALOG_RESOURCES, type CatalogResource } from '../../api/ops/catalog.js';
import { getGlobalOpts } from './factory.js';

const LIST_FIELDS = 'catalogId,manufacturer,model,peakPower,nominalPower,capacity,hasDatasheet,inInventory,inventoryId';

function resourceArg(value: string): CatalogResource {
  if (!(CATALOG_RESOURCES as readonly string[]).includes(value)) {
    throw new InvalidArgumentError(`must be one of ${CATALOG_RESOURCES.join(', ')}`);
  }
  return value as CatalogResource;
}

function numberOpt(name: string) {
  return (value: string): number => {
    const n = Number(value);
    if (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(n)) throw new InvalidArgumentError(`${name} must be a non-negative number`);
    return n;
  };
}

export function registerCatalogCommands(inventory: Command): void {
  const catalog = inventory
    .command('catalog')
    .description(
      "Suntropy's equipment catalogue: search manufacturer panels, inverters and batteries, and import one into the inventory with its datasheet",
    );

  catalog
    .command('search <resource>')
    .description(
      `Search the catalogue (resource: ${CATALOG_RESOURCES.join(', ')}). Give at least one filter. ` +
        'Power units: panels W of peak power, inverters kW of nominal power, batteries kWh of capacity. ' +
        `Fields: ${LIST_FIELDS}, specs (datasheet values), extra, countries, availableInCountry. Use --fields to change the summary.`,
    )
    .option('--brand <text>', 'Manufacturer (e.g. Jinko, Huawei, BYD)')
    .option('--model <text>', 'Model name or part of it (e.g. JKM440N)')
    .option('--min-power <n>', 'Minimum power or capacity, in the units above', numberOpt('--min-power'))
    .option('--max-power <n>', 'Maximum power or capacity, in the units above', numberOpt('--max-power'))
    .option('--country <iso2>', 'Country for availableInCountry (ISO 3166-1 alpha-2, default ES)')
    .option('--limit <n>', `Max results (1-${CATALOG_MAX_LIMIT})`, '20')
    .option('--offset <n>', 'Skip results (a multiple of --limit)', '0')
    .action(async (resource: string, opts) => {
      try {
        const global = getGlobalOpts(catalog);
        const res = resourceArg(resource);
        const limit = parseInt(opts.limit);
        const offset = parseInt(opts.offset);
        if (!Number.isInteger(limit) || limit < 1 || limit > CATALOG_MAX_LIMIT) {
          throw new InvalidArgumentError(`--limit must be between 1 and ${CATALOG_MAX_LIMIT}`);
        }
        if (!Number.isInteger(offset) || offset < 0 || offset % limit !== 0) {
          throw new InvalidArgumentError('--offset must be a multiple of --limit');
        }
        if (!opts.brand && !opts.model && opts.minPower === undefined && opts.maxPower === undefined) {
          throw new InvalidArgumentError('give at least one of --brand, --model, --min-power or --max-power');
        }
        if (opts.country !== undefined && !/^[A-Za-z]{2}$/.test(opts.country)) {
          throw new InvalidArgumentError('--country must be an ISO 3166-1 alpha-2 code');
        }
        const page = await invoke(CATALOG.search, global, {
          resource: res,
          brand: opts.brand,
          model: opts.model,
          minPower: opts.minPower,
          maxPower: opts.maxPower,
          country: opts.country,
          limit,
          offset,
        });
        outputPaginated(page.items, page.total, limit, offset, { ...global, fields: global.fields ?? LIST_FIELDS });
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  catalog
    .command('import <resource> <catalogId>')
    .description(
      'Import a catalogue device into the inventory with its datasheet. The datasheet is checked for test entries and ' +
        'inconsistent values (validation.verdict: verified, warning or unverified; a warning does not stop the import). ' +
        'Importing twice is not an error (added: false). Imported devices are read-only except costPerUnit, active and, for batteries, price. ' +
        'Output: { item, added, validation }',
    )
    .action(async (resource: string, catalogId: string) => {
      try {
        const global = getGlobalOpts(catalog);
        const res = resourceArg(resource);
        if (!/^\d{1,12}$/.test(catalogId)) throw new InvalidArgumentError('catalogId must be a number (from catalog search)');
        output(await invoke(CATALOG.import, global, { resource: res, catalogId }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });
}
