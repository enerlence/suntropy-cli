/**
 * Equipment catalogue: explore manufacturer devices (panels, inverters,
 * batteries) and import one into the inventory with its datasheet.
 *
 * Both versions print the v2 shape: items with `catalogId`, the power figure
 * of the type, `specs`, `inInventory`/`inventoryId`; the import answers
 * `{ item, added, validation }`.
 */
import { custom, operation, send } from '../core.js';
import { tenantOf, v2Page, type Json, type Page } from '../translate.js';

export const CATALOG_RESOURCES = ['panels', 'inverters', 'batteries'] as const;
export type CatalogResource = (typeof CATALOG_RESOURCES)[number];
export const CATALOG_MAX_LIMIT = 50;

/** v1 type of each resource. */
const V1_TYPE: Record<CatalogResource, string> = { panels: 'panel', inverters: 'inverter', batteries: 'battery' };

export interface CatalogSearchInput {
  resource: CatalogResource;
  brand?: string;
  model?: string;
  /** Panels: W of peak power. Inverters: kW of nominal power. Batteries: kWh of capacity. */
  minPower?: number;
  maxPower?: number;
  country?: string;
  limit: number;
  /** A multiple of `limit`: the catalogue pages by whole pages. */
  offset: number;
}

/** A v1 search item in the v2 shape. */
export function catalogItemFromV1(item: Json) {
  const { technicalSheetDocumentURL, ...specs } = (item.device ?? {}) as Json;
  return {
    catalogId: Number(item.externalId),
    manufacturer: item.manufacturer ?? null,
    model: item.model ?? null,
    ...(item.peakPower !== undefined ? { peakPower: item.peakPower } : {}),
    ...(item.nominalPower !== undefined ? { nominalPower: item.nominalPower } : {}),
    ...(item.capacity !== undefined ? { capacity: item.capacity } : {}),
    hasDatasheet: Boolean(item.hasDatasheet),
    countries: item.countries ?? [],
    availableInCountry: Boolean(item.availableInCountry),
    inInventory: Boolean(item.inClientInventory),
    inventoryId: item.inClientInventory ? item.catalogDeviceId ?? null : null,
    specs,
    extra: item.extra ?? {},
  };
}

export const CATALOG = {
  search: operation<CatalogSearchInput, Page>('inventory.catalog.search', {
    v1: custom(async (ctx, q) => {
      const data = await send(ctx, 'get', '/inventory-catalog/search', {
        query: {
          type: V1_TYPE[q.resource],
          brand: q.brand,
          name: q.model,
          minPower: q.minPower,
          maxPower: q.maxPower,
          country: q.country,
          page: q.offset / q.limit + 1,
          pageSize: q.limit,
        },
      });
      const items = ((data?.items ?? []) as Json[]).map(catalogItemFromV1);
      // Without a total, a full page means there may be more.
      const total = typeof data?.total === 'number' ? data.total : q.offset + items.length + (items.length === q.limit ? 1 : 0);
      return { items, total };
    }),
    v2: custom(async (ctx, q) => {
      const env = await send(ctx, 'get', `/inventory/catalog/${q.resource}`, {
        query: {
          brand: q.brand,
          model: q.model,
          minPower: q.minPower,
          maxPower: q.maxPower,
          country: q.country,
          limit: q.limit,
          offset: q.offset,
        },
      });
      return v2Page(env);
    }),
  }),

  import: operation<{ resource: CatalogResource; catalogId: string }, Json>('inventory.catalog.import', {
    v1: custom(async (ctx, { resource, catalogId }) => {
      // Checking the datasheet can take a while (up to ~1 min).
      const r = await send(ctx, 'post', '/inventory-catalog/import', {
        body: { type: V1_TYPE[resource], externalId: catalogId },
        timeout: 90000,
      });
      const tenant = tenantOf(ctx);
      return {
        item: { ...(r?.device ?? {}), ...(tenant ? { clientUID: tenant } : {}) },
        added: Boolean(r?.addedToInventory),
        validation: r?.validation ?? null,
      };
    }),
    v2: custom(async (ctx, { resource, catalogId }) => {
      const env = await send(ctx, 'post', `/inventory/catalog/${resource}/${encodeURIComponent(catalogId)}/import`, {
        body: {},
        timeout: 90000,
      });
      return env?.data;
    }),
  }),
};
