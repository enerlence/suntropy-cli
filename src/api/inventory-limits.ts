/**
 * Length limits of the inventory text fields, checked before a create or an
 * update is sent. A text longer than its column makes MySQL (strict mode)
 * reject the write, and the server may answer a bare 500 that names no field.
 *
 * The limits are those of the production columns, not those of the entities in
 * `solar` main: there `DESCRIPTION` is already `text` (solar#158), but the
 * production tables are still `varchar(255)` (checked 2026-12-18). Once they
 * are migrated, raise `DESCRIPTION_MAX` (`text` holds 65,535 bytes, so 16,383
 * characters always fit).
 */
import axios from 'axios';
import { CliError, withErrorHint } from '../client.js';
import type { Operation, Side } from './core.js';

/** TypeORM's default `varchar`. */
const VARCHAR = 255;
export const DESCRIPTION_MAX = 255;
const INTERNAL_REFERENCE_MAX = 64;

/** Maximum characters per field; a nested object describes a relation (one object or a list). */
export interface TextLimits {
  [field: string]: number | TextLimits;
}

const varchars = (...fields: string[]): TextLimits => Object.fromEntries(fields.map((f) => [f, VARCHAR]));

const COMMON = varchars('referenceId', 'imageUrl', 'technicalSheetDocumentURL');
const DEVICE: TextLimits = { ...COMMON, name: VARCHAR, description: DESCRIPTION_MAX, internalReference: INTERNAL_REFERENCE_MAX };
const DEVICE_KIT: TextLimits = { ...COMMON, identifier: VARCHAR, description: DESCRIPTION_MAX };
const FIELD_OPTIONS = varchars('label', 'value', 'color');
const CUSTOM_FIELD: TextLimits = { label: VARCHAR, customFieldOptions: FIELD_OPTIONS };
const FIELD_VALUES = varchars('value');

/**
 * Limits by operation group: the resource name, or `kits.<component>`. Only
 * fields with a column are listed (e.g. solar kits have no description).
 */
export const INVENTORY_TEXT_LIMITS: Record<string, TextLimits> = {
  panels: DEVICE,
  inverters: DEVICE,
  // `solar_batteries.DESCRIPTION` is `longtext`, in production too: no limit.
  batteries: { ...COMMON, ...varchars('name', 'availableCapacities'), internalReference: INTERNAL_REFERENCE_MAX },
  chargers: { ...COMMON, ...varchars('name', 'protectionType'), description: DESCRIPTION_MAX },
  // `name` is the v2 alias of `identifier`.
  heatpumps: { ...COMMON, ...varchars('identifier', 'name'), description: DESCRIPTION_MAX },
  'custom-assets': {
    ...COMMON,
    ...varchars('label', 'identifier', 'referenceUrl'),
    description: DESCRIPTION_MAX,
    customAssetCustomField: FIELD_VALUES,
    customFields: FIELD_VALUES,
  },
  'custom-asset-types': { ...varchars('label', 'image'), customFields: CUSTOM_FIELD },
  'custom-fields': CUSTOM_FIELD,
  'charger-kits': DEVICE_KIT,
  'heatpump-kits': DEVICE_KIT,
  kits: varchars('identifier', 'imageUrl', 'buyUrl', 'referenceId'),
  'kits.panels': DEVICE,
  'kits.inverters': DEVICE,
  'kits.batteries': varchars('name', 'referenceId'),
  manufacturers: varchars('name', 'imageUrl'),
};

function advice(field: string): string {
  if (field === 'description') return 'Shorten it: put technical data in its own fields or in the technical sheet.';
  if (/url$/i.test(field)) return 'Use a shorter URL.';
  return 'Shorten it.';
}

/** One sentence per text in `body` that does not fit. */
function tooLong(body: unknown, limits: TextLimits, path = ''): string[] {
  if (Array.isArray(body)) return body.flatMap((item, i) => tooLong(item, limits, `${path}[${i}]`));
  if (!body || typeof body !== 'object') return [];
  return Object.entries(limits).flatMap(([field, limit]) => {
    const value = (body as Record<string, unknown>)[field];
    const at = path ? `${path}.${field}` : field;
    if (typeof limit !== 'number') return tooLong(value, limit, at);
    if (typeof value !== 'string') return [];
    const length = [...value].length; // MySQL counts code points, not UTF-16 units.
    return length > limit ? [`${at} is ${length} characters; the maximum is ${limit}. ${advice(field)}`] : [];
  });
}

/** Fails with `VALUE_TOO_LONG` (the code of the API v2) when a text does not fit, naming every such field. */
export function assertTextLimits(body: unknown, limits: TextLimits): void {
  const problems = tooLong(body, limits);
  if (problems.length > 0) throw new CliError(problems.join(' '), 'VALUE_TOO_LONG', 400);
}

const SERVER_ERROR_HINT =
  'The server did not give the cause. Before retrying, check the long text fields (most hold up to 255 characters) and the type of each value.';

/** An inventory create or update that checks its texts first, and adds a hint when the server answers 500. */
export function withTextLimits<I extends { body?: unknown }, O>(resource: string, op: Operation<I, O>): Operation<I, O> {
  const limits = INVENTORY_TEXT_LIMITS[resource];
  if (!limits) throw new Error(`No text limits for inventory resource: ${resource}`);
  const guard = (side: Side<I, O>): Side<I, O> => ({
    ...side,
    async run(ctx, input) {
      assertTextLimits(input.body, limits);
      try {
        return await side.run(ctx, input);
      } catch (err) {
        throw axios.isAxiosError(err) && err.response?.status === 500 ? withErrorHint(err, SERVER_ERROR_HINT) : err;
      }
    },
  });
  return { ...op, ...(op.v1 ? { v1: guard(op.v1) } : {}), ...(op.v2 ? { v2: guard(op.v2) } : {}) };
}
