/**
 * Battery (storage) studies: create, read and save them, simulate a battery
 * with every management strategy and find the right one (optimizer), plus the
 * real curves a study needs (Datadis for consumption, a monitored plant for
 * consumption and production) in the curve format of studies.
 *
 * Both versions print the same shapes. v1 (user JWT or legacy key) talks to
 * Solar (`/battery-study`, `/api/batteries/*`) and to the REST API of Suntropy
 * Connect (`/integrations/*`) with the same credential; v2 (`sun_…` keys) goes
 * through the public API gateway.
 */
import axios from 'axios';
import { custom, operation, send, type Ctx } from '../core.js';
import { resolveGateway } from '../../connect/gateway.js';
import { v2Page, type Json, type Page } from '../translate.js';

export const BATTERY_STRATEGIES = ['selfConsumption', 'timeOfUse', 'solarTimeOfUse', 'peakShaving', 'optimal'] as const;
export const BATTERY_CRITERIA = ['annualSavings', 'payback', 'selfConsumptionPercentage', 'selfConsumptionDays', 'excessTotal'] as const;
export const DATADIS_MEASURES = ['consumption', 'grid_import', 'surplus', 'generation'] as const;
export const PLANT_CURVE_METRICS = ['consumption', 'pv_yield', 'grid_import', 'grid_export', 'battery_charge', 'battery_discharge'] as const;

export interface BatterySource {
  studyId?: string;
  study?: Json;
}
export interface BatteryChoice {
  batteryId?: number;
  capacityKwh?: number;
  cost?: number;
}
export interface SimulateInput extends BatterySource {
  battery?: BatteryChoice;
  strategies?: string[];
}
export interface OptimizeInput extends BatterySource {
  criterion: string;
  goal?: 'maximize' | 'meet';
  threshold?: number;
  mode?: 'capacity' | 'inventory';
  searchCatalog?: 'whenNoMatch' | 'always' | 'never';
  country?: string;
}

/** The engine runs a year hour by hour for each battery or capacity: give it time. */
const SLOW = 120000;
/** A year of plant curves with the missing hours rebuilt (several model runs on the server). */
const SYNTHETIC = 240000;

const bodyOf = (input: Json) => Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));

/** Connect's REST API with the user's Suntropy credential (v1 side). */
async function connect(ctx: Ctx, path: string, query: Record<string, unknown>, timeout = SLOW): Promise<any> {
  const base = resolveGateway(undefined, (ctx.profile as any)?.connect?.gateway);
  const params = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined));
  const res = await axios.get(`${base}${path}`, {
    params,
    headers: { Authorization: `Bearer ${ctx.token}` },
    timeout,
  });
  return res.data;
}

export const BATTERIES = {
  simulate: operation<SimulateInput, Json>('batteries.simulate', {
    v1: custom(async (ctx, input) => send(ctx, 'post', '/api/batteries/simulation', { body: bodyOf(input as Json), timeout: SLOW })),
    v2: custom(async (ctx, input) =>
      (await send(ctx, 'post', '/calculations/battery-simulation', { body: bodyOf(input as Json), timeout: SLOW }))?.data,
    ),
  }),
  optimize: operation<OptimizeInput, Json>('batteries.optimize', {
    v1: custom(async (ctx, input) => send(ctx, 'post', '/api/batteries/optimization', { body: bodyOf(input as Json), timeout: SLOW })),
    v2: custom(async (ctx, input) =>
      (await send(ctx, 'post', '/calculations/battery-optimization', { body: bodyOf(input as Json), timeout: SLOW }))?.data,
    ),
  }),
};

export const BATTERY_STUDIES = {
  list: operation<{ limit: number; offset: number; name?: string; clientName?: string }, Page>('batteryStudies.list', {
    v1: custom(async (ctx, q) => {
      const r = await send(ctx, 'post', '/battery-study/findWithPaginationAndFilters', {
        query: { limit: q.limit, offset: q.offset },
        body: bodyOf({ name: q.name, clientName: q.clientName }),
      });
      // [items, total, …]
      return { items: (r?.[0] ?? []) as Json[], total: Number(r?.[1] ?? 0) };
    }),
    v2: custom(async (ctx, q) =>
      v2Page(await send(ctx, 'get', '/studies/batteries', { query: { limit: q.limit, offset: q.offset, name: q.name, clientName: q.clientName } })),
    ),
  }),
  get: operation<{ id: string }, Json>('batteryStudies.get', {
    v1: custom(async (ctx, { id }) => {
      const study = await send(ctx, 'get', `/battery-study/findById/${encodeURIComponent(id)}`);
      if (!study || typeof study !== 'object') throw Object.assign(new Error('Battery study not found'), { status: 404 });
      return study;
    }),
    v2: custom(async (ctx, { id }) => send(ctx, 'get', `/studies/batteries/${encodeURIComponent(id)}`)),
  }),
  create: operation<{ study: Json; stateId?: number }, Json>('batteryStudies.create', {
    v1: custom(async (ctx, { study, stateId }) =>
      send(ctx, 'post', '/battery-study', { query: { idSolarStudyState: stateId, creditAmount: -1 }, body: { ...study, _id: undefined } }),
    ),
    v2: custom(async (ctx, { study, stateId }) => (await send(ctx, 'post', '/studies/batteries', { query: { stateId }, body: study }))?.data),
  }),
  save: operation<{ id: string; study: Json; stateId?: number }, Json>('batteryStudies.save', {
    // With an _id the app's save updates the study (no credit).
    v1: custom(async (ctx, { id, study, stateId }) =>
      send(ctx, 'post', '/battery-study', { query: { idSolarStudyState: stateId }, body: { ...study, _id: id } }),
    ),
    v2: custom(async (ctx, { id, study, stateId }) =>
      send(ctx, 'put', `/studies/batteries/${encodeURIComponent(id)}`, { query: { stateId }, body: { ...study, _id: id } }),
    ),
  }),
};

export const REAL_CURVES = {
  datadisSupplies: operation<{ authorizedNif?: string }, Json>('curves.datadis.supplies', {
    v1: custom(async (ctx, q) => connect(ctx, '/integrations/consumption/supplies', q)),
    v2: custom(async (ctx, q) => (await send(ctx, 'get', '/connect/consumption/supplies', { query: q }))?.data),
  }),
  datadisContract: operation<{ supply: string; authorizedNif?: string }, Json>('curves.datadis.contract', {
    v1: custom(async (ctx, q) => connect(ctx, '/integrations/consumption/contract', q)),
    v2: custom(async (ctx, q) => (await send(ctx, 'get', '/connect/consumption/contract', { query: q }))?.data),
  }),
  datadisCurve: operation<{ supply: string; authorizedNif?: string; from?: string; to?: string; measure?: string }, Json>(
    'curves.datadis.curve',
    {
      v1: custom(async (ctx, q) => connect(ctx, '/integrations/consumption/curve', q)),
      v2: custom(async (ctx, q) => (await send(ctx, 'get', '/connect/consumption/curve', { query: q, timeout: SLOW }))?.data),
    },
  ),
  plantCurves: operation<
    { plantId: string; from: string; to: string; metrics?: string; fill?: 'synthetic'; latitude?: number; longitude?: number },
    Json
  >('curves.plant', {
    v1: custom(async (ctx, { plantId, ...q }) => connect(ctx, `/integrations/monitoring/plants/${encodeURIComponent(plantId)}/study-curves`, q, SYNTHETIC)),
    v2: custom(async (ctx, { plantId, ...q }) =>
      (await send(ctx, 'get', `/connect/monitoring/plants/${encodeURIComponent(plantId)}/study-curves`, { query: q, timeout: SYNTHETIC }))?.data,
    ),
  }),
};
