import { Command, InvalidArgumentError } from 'commander';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { handleApiError } from '../../client.js';
import { output, outputError, outputPaginated } from '../../output.js';
import { invoke } from '../../api/core.js';
import {
  BATTERIES,
  BATTERY_CRITERIA,
  BATTERY_STRATEGIES,
  BATTERY_STUDIES,
  DATADIS_MEASURES,
  PLANT_CURVE_METRICS,
  REAL_CURVES,
  type BatterySource,
} from '../../api/ops/batteries.js';
import { getGlobalOpts } from '../inventory/factory.js';
import { inventoryOps } from '../../api/ops/inventory.js';
import { RESOURCES } from '../inventory/resources.js';
import { REFERENCE } from '../../api/ops/reference.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const OBJECT_ID = /^[a-fA-F0-9]{24}$/;

const readJson = (file: string) => JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf-8'));
const writeJson = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n');

function num(name: string, { min = 0, integer = false } = {}) {
  return (value: string): number => {
    const n = Number(value.replace(',', '.'));
    if (!Number.isFinite(n) || n < min || (integer && !Number.isInteger(n))) {
      throw new InvalidArgumentError(`${name} must be ${integer ? 'an integer' : 'a number'} ≥ ${min}`);
    }
    return n;
  };
}
function oneOf<T extends readonly string[]>(name: string, values: T) {
  return (value: string): T[number] => {
    if (!(values as readonly string[]).includes(value)) throw new InvalidArgumentError(`${name} must be one of ${values.join(', ')}`);
    return value as T[number];
  };
}
function date(name: string) {
  return (value: string): string => {
    if (!DATE.test(value)) throw new InvalidArgumentError(`${name} must be YYYY-MM-DD`);
    return value;
  };
}
function studyId(value: string): string {
  if (!OBJECT_ID.test(value)) throw new InvalidArgumentError('the battery study id is the MongoDB id (24 hex characters, batteryStudyId)');
  return value;
}

/**
 * `--study <batteryStudyId>`, `--solar-study <solarStudyId>` or `--file <study.json>`
 * (the file overrides the saved study field by field).
 */
function sourceOf(opts: { study?: string; solarStudy?: string; file?: string }): BatterySource {
  if (!opts.study && !opts.solarStudy && !opts.file) {
    throw new InvalidArgumentError('give --study <batteryStudyId>, --solar-study <solarStudyId> or --file <study.json>');
  }
  if (opts.study && opts.solarStudy) throw new InvalidArgumentError('--study (battery study) and --solar-study go apart');
  if (opts.solarStudy && !OBJECT_ID.test(opts.solarStudy)) {
    throw new InvalidArgumentError('the solar study id is the MongoDB id (24 hex characters, solarStudyId)');
  }
  return {
    ...(opts.study ? { studyId: studyId(opts.study) } : {}),
    ...(opts.solarStudy ? { solarStudyId: opts.solarStudy } : {}),
    ...(opts.file ? { study: readJson(opts.file) } : {}),
  };
}

const SOLAR_STUDY_SOURCE =
  'Saved solar study: its curves, tariff and integrated battery (to keep the chosen battery in it: `studies batteries set`)';

/**
 * A curve file: a PowerCurve ({days}) or the output of the curve commands
 * ({data:{days}} or {days}). The curve of a file and, when a curve command wrote it, where it comes from
 * (`source`: Datadis or a monitored plant, and which days have estimated hours).
 */
function curveFileFrom(file: string): { curve: { days: unknown[] }; source?: Record<string, unknown> } {
  const raw = readJson(file);
  const days = raw?.days ?? raw?.data?.days ?? raw?.curve?.days;
  if (!Array.isArray(days) || !days.length) throw new InvalidArgumentError(`${file} has no hourly curve (days[])`);
  const source = raw?.source && typeof raw.source === 'object' && !Array.isArray(raw.source) ? raw.source : undefined;
  return { curve: { days }, ...(source ? { source } : {}) };
}

/** Sum of a curve, kWh (to tell later whether the study still has this curve). */
function curveTotal(days: any[]): number {
  let total = 0;
  for (const d of days) for (const v of Object.values<any>(d?.valuesList ?? {})) total += Number(v) || 0;
  return Math.round(total * 1000) / 1000;
}

/** What the study keeps about where an imported curve comes from (`curveSources`). */
function curveSourceOf(source: Record<string, unknown> | undefined, days: any[]) {
  if (!source) return undefined;
  return { ...source, totalKwh: curveTotal(days), importedAt: new Date().toISOString() };
}

const PERIODS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'] as const;
export const EXCESSES_MODES = ['gridSelling', 'noInjection', 'virtualBattery', 'PPA'] as const;

/** `{"p1":0.15,...}` → only p1..p6 with numbers ≥ 0 (the rest is an error, not silently dropped). */
function periodValues(name: string, { maxHint }: { maxHint?: { value: number; message: string } } = {}) {
  return (value: string): Record<string, number> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new InvalidArgumentError(`${name} must be JSON like {"p1":0.15,"p2":0.10}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new InvalidArgumentError(`${name} must be a JSON object {"p1":…}`);
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const key = k.toLowerCase();
      if (key === 'units') continue;
      if (!(PERIODS as readonly string[]).includes(key)) throw new InvalidArgumentError(`${name}: unknown period ${k} (p1..p6)`);
      const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v);
      if (!Number.isFinite(n) || n < 0) throw new InvalidArgumentError(`${name}: ${k} must be a number ≥ 0`);
      if (maxHint && n > maxHint.value) throw new InvalidArgumentError(`${name}: ${k}=${n} ${maxHint.message}`);
      out[key] = n;
    }
    if (!Object.keys(out).length) throw new InvalidArgumentError(`${name} has no period (p1..p6)`);
    return out;
  };
}

const listOf = (data: any): Record<string, any>[] => (Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : []);
const plain = (s: unknown) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s,._-]/g, '')
    .toLowerCase();

/** An access tariff of the market by id (13) or name (2.0TD, 3.0TD, 6.1TD…), as the app keeps it in `atrTariff`. */
export function findTariff(tariffs: Record<string, any>[], wanted: string): Record<string, any> {
  const id = /^\d+$/.test(wanted) ? Number(wanted) : undefined;
  const found = tariffs.find((t) =>
    id !== undefined ? t.idTarifaATR === id : [t.nombre, t.nombreTarifa, t.label].some((n) => n && plain(n) === plain(wanted)),
  );
  if (!found) {
    throw new InvalidArgumentError(
      `tariff ${wanted} not found. Available: ${tariffs.map((t) => `${t.idTarifaATR}=${t.nombre}`).join(', ') || '(none)'}`,
    );
  }
  return found;
}

/** A geographical zone by id (1) or name (peninsula, canarias, baleares, ceuta…), as the app keeps it in `geographicalZone`. */
export function findZone(zones: Record<string, any>[], wanted: string): Record<string, any> {
  const id = /^\d+$/.test(wanted) ? Number(wanted) : undefined;
  const found =
    zones.find((z) => (id !== undefined ? z.idZona === id : plain(z.nombre) === plain(wanted))) ??
    (id === undefined ? zones.find((z) => plain(z.nombre).includes(plain(wanted))) : undefined);
  if (!found) {
    throw new InvalidArgumentError(`zone ${wanted} not found. Available: ${zones.map((z) => `${z.idZona}=${z.nombre}`).join(', ') || '(none)'}`);
  }
  return found;
}

/** Energy periods and power periods of a tariff, as the app counts them (2.0TD: 3 and 2). */
function periodsOf(tariff: Record<string, any> | undefined): { energy: number; power: number } | undefined {
  if (!tariff) return undefined;
  const energy = Number(tariff.periods) || 3;
  const power = Number(tariff.powerPeriods) || (tariff.nombre === '2.0TD' || energy === 3 ? 2 : energy);
  return { energy, power };
}

const filled = (values: Record<string, any> | undefined, n: number) =>
  PERIODS.slice(0, n).filter((k) => typeof values?.[k] === 'number' && Number.isFinite(values[k]));

/**
 * What a battery study still lacks for the strategies with tariff periods, in the words of the commands that fill it.
 * selfConsumption only needs the curves; timeOfUse/solarTimeOfUse need tariff, zone and energy prices (peakShaving also
 * power prices and contracted power: `peakShavingMissing`).
 */
export function batteryStudyMissing(study: Record<string, any>): string[] {
  const missing: string[] = [];
  if (!study.consumption?.days?.length) missing.push('consumption curve (set-curves --consumption)');
  if (study.hasSolarInstallation && !study.uploadedProductionCurve?.productionFileCurve?.days?.length) {
    missing.push('production curve (set-curves --production, or --no-solar)');
  }
  const periods = periodsOf(study.atrTariff);
  if (!periods) missing.push('access tariff (set-tariff --tariff)');
  if (!study.geographicalZone) missing.push('geographical zone (set-tariff --zone)');
  if (periods) {
    const energy = filled(study.energyPrices, periods.energy);
    if (energy.length < periods.energy) missing.push(`energy prices ${PERIODS.slice(0, periods.energy).filter((k) => !energy.includes(k)).join(',')} (set-prices --energy)`);
  }
  return missing;
}

/** What peakShaving (and the power term of the app's step 1) still needs: optional for the other strategies. */
export function peakShavingMissing(study: Record<string, any>): string[] {
  const periods = periodsOf(study.atrTariff);
  if (!periods) return [];
  const out: string[] = [];
  const power = filled(study.powerPrices, periods.power);
  if (power.length < periods.power) out.push(`power prices ${PERIODS.slice(0, periods.power).filter((k) => !power.includes(k)).join(',')} (set-prices --power)`);
  const contracted = filled(study.contractedPower, periods.power);
  if (contracted.length < periods.power) out.push(`contracted power ${PERIODS.slice(0, periods.power).filter((k) => !contracted.includes(k)).join(',')} (set-tariff --contracted)`);
  return out;
}

/** `missing` (needed) and `forPeakShaving` (only to value peakShaving) for the outputs. */
function missingFields(study: Record<string, any>) {
  const missing = batteryStudyMissing(study);
  const forPeakShaving = peakShavingMissing(study);
  return { ...(missing.length ? { missing } : {}), ...(forPeakShaving.length ? { forPeakShaving } : {}) };
}

async function tariffAndZone(global: any, market: string, tariff?: string, zone?: string) {
  const out: { atrTariff?: Record<string, any>; geographicalZone?: Record<string, any> } = {};
  if (tariff !== undefined) out.atrTariff = findTariff(listOf(await invoke(REFERENCE.tariffs, global, { market })), tariff);
  if (zone !== undefined) out.geographicalZone = findZone(listOf(await invoke(REFERENCE.zones, global, { market })), zone);
  return out;
}

/** The study title the app writes when the client name changes (`generateSolarStudyTitle`). */
const studyTitle = (clientName: string | undefined, date: string) =>
  clientName ? `Estudio para ${clientName} ${date}` : `Estudio de baterías ${date}`;

const clientFullName = (cd: Record<string, any> | undefined) => [cd?.identifier, cd?.surname].filter(Boolean).join(' ').trim() || undefined;

/** Client options shared by `create` and `set-client` (same fields as the app's step 1). */
function addClientOptions(cmd: Command): Command {
  return cmd
    .option('--client-name <name>', 'Client name or company name (clientDetails.identifier)')
    .option('--surname <surname>', 'Client surname')
    .option('--tax-id <nif>', 'NIF/CIF (clientDetails.dniOrCif)')
    .option('--email <email>', 'Client email')
    .option('--phone <phone>', 'Client phone')
    .option('--address <address>', 'Address of the supply')
    .option('--cups <cups>', 'CUPS of the supply');
}

function applyClient(study: Record<string, any>, opts: Record<string, any>): boolean {
  const cd: Record<string, any> = { ...(study.clientDetails || {}) };
  const map: Record<string, string> = {
    clientName: 'identifier',
    surname: 'surname',
    taxId: 'dniOrCif',
    email: 'email',
    phone: 'phoneNumber',
    address: 'address',
    cups: 'cups',
  };
  let changed = false;
  for (const [opt, field] of Object.entries(map)) {
    if (opts[opt] !== undefined) {
      cd[field] = String(opts[opt]).trim();
      changed = true;
    }
  }
  study.clientDetails = cd;
  return changed;
}

/** What the app shows in the consumption step for a curve that was imported, not typed by period. */
const IMPORTED_CONSUMPTION_MODE = 'upload';

/** What is worth reading of a battery study (no curves), and what it still lacks. */
function studySummary(study: Record<string, any>) {
  const cfg = study.batteriesConfiguration || {};
  const battery = cfg.batteries;
  const capacity = cfg.capacity ?? (battery && !battery.isModular ? battery.capacity : undefined) ?? null;
  const missing = batteryStudyMissing(study);
  const forPeakShaving = peakShavingMissing(study);
  if (!clientFullName(study.clientDetails)) missing.unshift('client name (set-client --client-name)');
  if (!battery?.batteryId) missing.push('battery (set-battery --battery-id)');
  else if (!capacity) missing.push('capacity (set-battery --capacity)');
  if (!cfg.strategy) missing.push('strategy (set-battery --strategy)');
  return {
    _id: study._id,
    name: study.name,
    clientName: clientFullName(study.clientDetails) ?? null,
    hasSolarInstallation: study.hasSolarInstallation,
    consumptionDays: study.consumption?.days?.length ?? 0,
    productionDays: study.uploadedProductionCurve?.productionFileCurve?.days?.length ?? 0,
    consumptionIntroductionMode: study.consumptionIntroductionMode ?? null,
    atrTariff: study.atrTariff?.nombre ?? null,
    geographicalZone: study.geographicalZone?.nombre ?? null,
    energyPrices: study.energyPrices ?? null,
    powerPrices: study.powerPrices ?? null,
    contractedPower: study.contractedPower ?? null,
    excesses: study.economicResults
      ? { mode: study.economicResults.excessesCompensationMode ?? null, priceEurMWh: study.economicResults.excessesBuyPrice ?? null }
      : null,
    batteryId: battery?.batteryId ?? null,
    battery: battery?.name ?? null,
    capacity,
    strategy: cfg.strategy ?? null,
    cost: cfg.cost ?? null,
    complete: missing.length === 0,
    ...(missing.length ? { missing } : {}),
    ...(forPeakShaving.length ? { forPeakShaving } : {}),
  };
}

/** The part of a simulation worth reading in a conversation (the full one with --full). */
function simulationSummary(r: any) {
  const selected = r?.summary?.strategies?.[r?.selectedStrategy];
  return {
    capacityKwh: r?.capacityKwh,
    tariffPeriods: r?.tariffPeriods,
    selectedStrategy: r?.selectedStrategy,
    annualSavingsByStrategy: r?.annualSavingsByStrategy,
    unavailable: Object.fromEntries(
      Object.entries(r?.summary?.strategies ?? {})
        .filter(([, k]: any) => k && k.available === false)
        .map(([s, k]: any) => [s, k.unavailableReason]),
    ),
    selected: selected && {
      gridImportKwh: selected.gridImportKwh,
      gridExportKwh: selected.gridExportKwh,
      chargeFromGridKwh: selected.chargeFromGridKwh,
      dischargeKwh: selected.dischargeKwh,
      equivalentCycles: selected.equivalentCycles,
      powerTermSavings: selected.powerTermSavings,
      proposedContractedPower: selected.proposedContractedPower,
    },
    baseline: r?.summary?.baseline && {
      gridImportKwh: r.summary.baseline.gridImportKwh,
      gridExportKwh: r.summary.baseline.gridExportKwh,
      energyCost: r.summary.baseline.energyCost,
    },
  };
}

export function registerBatteryStudiesCommands(program: Command): void {
  const studies = program
    .command('battery-studies')
    .description(
      'Battery (storage) studies: consumers with or without PV. Create them from the client and the real curves (`create`), set the ' +
        'tariff, zone and prices (`set-tariff`, `set-prices`; never `studies set …`, that is for solar study files), put real curves in them ' +
        '(from `suntropy consumption datadis curve` or `consumption plant-curves`), simulate a battery with every ' +
        `management strategy (${BATTERY_STRATEGIES.join(', ')}; optimal is a theoretical upper bound) and find the right battery. ` +
        'Same engine as the Suntropy app. If there is a solar study, the battery goes INSIDE it (`studies batteries set`), ' +
        'not in a battery study; simulate/optimize take --solar-study to compare batteries on it.',
    );

  studies
    .command('list')
    .description('List battery studies (metadata; batteryStudyId is the id for the other commands)')
    .option('--name <text>', 'Filter by name')
    .option('--client-name <text>', 'Filter by client name')
    .option('--limit <n>', 'Max results', '20')
    .option('--offset <n>', 'Skip results', '0')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        const limit = parseInt(opts.limit);
        const offset = parseInt(opts.offset);
        const page = await invoke(BATTERY_STUDIES.list, global, { limit, offset, name: opts.name, clientName: opts.clientName });
        outputPaginated(page.items, page.total, limit, offset, {
          ...global,
          fields: global.fields ?? 'batteryStudyId,idBatteryStudyMetadata,name,clientName,completionPercentage,creationTimestamp',
        });
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('get <batteryStudyId>')
    .description(
      'Get the complete battery study. With --out, write it to a file (curves included) and print a summary; with --summary, only ' +
        'the summary (client, tariff, prices, battery, capacity, strategy and `missing`: what is left before the study is complete).',
    )
    .option('--out <file>', 'Write the study JSON to this file')
    .option('--summary', 'Print only the summary (no curves)')
    .action(async (id: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        const study = await invoke(BATTERY_STUDIES.get, global, { id: studyId(id) });
        if (opts.out) {
          writeJson(opts.out, study);
          output({ file: opts.out, ...studySummary(study) }, global);
        } else output(opts.summary ? studySummary(study) : study, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  addClientOptions(
    studies
      .command('create')
      .description(
        'Create a battery study (spends one credit, like the app). Without --file, from flags: the client (--client-name) and the ' +
          'real curves (--consumption and --production, or --no-solar), so no JSON is written by hand. With --file, that JSON (the ' +
          'flags override it). Then `set-tariff` and `set-prices`. Output: the metadata (batteryStudyId) and what is still missing.',
      ),
  )
    .option('--file <study.json>', 'Study JSON (- for stdin); optional')
    .option('--name <title>', 'Study title (default: "Estudio para <client> <date>", as the app)')
    .option('--consumption <file>', 'Consumption curve file (`consumption datadis curve --out` or `consumption plant-curves --out-dir`)')
    .option('--production <file>', 'PV production curve file (sets hasSolarInstallation)')
    .option('--no-solar', 'Consumer without PV')
    .option('--market <code>', 'Market (es, pt…)')
    .option('--state-id <n>', 'Study state of the tenant', num('--state-id', { min: 1, integer: true }))
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        const fromFile = opts.file ? readJson(opts.file) : {};
        if (!opts.file && !opts.clientName) throw new InvalidArgumentError('give --client-name (or --file <study.json>)');
        if (!opts.file && !opts.consumption) throw new InvalidArgumentError('give --consumption <file> (or --file <study.json>)');
        if (opts.production && opts.solar === false) throw new InvalidArgumentError('--production and --no-solar go apart');
        const date = new Date().toISOString().split('T')[0];
        const study: Record<string, any> = { studyMode: 'battery', ...fromFile };
        applyClient(study, opts);
        if (!opts.file) {
          // The defaults of a new study in the app (BatteryStudy constructor).
          study.market = opts.market ?? study.market ?? 'es';
          study.creationTimestamp ??= date;
          study.energyPrices ??= { units: '€/kWh' };
          study.instalationPhaseNumber ??= 'single_phase';
          study.economicResults = {
            inflation: 3,
            excessesCompensationMode: 'gridSelling',
            commercialFeePercentage: 85,
            taxesPercentage: 21,
            includeTaxes: false,
            margen: 0,
            instalationLifeTime: 15,
            excessesBuyPrice: 50,
            guaranteeProductionPercentage: 85,
            ...(study.economicResults || {}),
          };
        } else if (opts.market) study.market = opts.market;
        const sources: Record<string, unknown> = { ...(study.curveSources ?? {}) };
        if (opts.consumption) {
          const f = curveFileFrom(opts.consumption);
          study.consumption = f.curve;
          study.consumptionIntroductionMode = IMPORTED_CONSUMPTION_MODE;
          sources.consumption = curveSourceOf(f.source, f.curve.days);
        }
        if (opts.production) {
          const f = curveFileFrom(opts.production);
          study.hasSolarInstallation = true;
          study.uploadedProductionCurve = { ...(study.uploadedProductionCurve || {}), productionFileCurve: f.curve };
          sources.production = curveSourceOf(f.source, f.curve.days);
        } else if (opts.solar === false) {
          study.hasSolarInstallation = false;
          delete study.uploadedProductionCurve;
          delete sources.production;
          if (!opts.file) study.economicResults.excessesCompensationMode = 'noInjection';
        }
        if (study.hasSolarInstallation === undefined) {
          throw new InvalidArgumentError('say whether there is PV: --production <file> or --no-solar');
        }
        for (const k of Object.keys(sources)) if (sources[k] === undefined) delete sources[k];
        if (Object.keys(sources).length) study.curveSources = sources;
        if (study.consumption?.days?.length && !study.consumptionIntroductionMode) study.consumptionIntroductionMode = IMPORTED_CONSUMPTION_MODE;
        if (opts.name) study.name = opts.name;
        else if (!study.name) study.name = studyTitle(clientFullName(study.clientDetails), study.creationTimestamp ?? date);
        const saved: any = await invoke(BATTERY_STUDIES.create, global, { study, stateId: opts.stateId });
        output(
          {
            ...(saved && typeof saved === 'object' ? saved : { saved }),
            name: study.name,
            clientName: clientFullName(study.clientDetails) ?? null,
            hasSolarInstallation: study.hasSolarInstallation,
            consumptionDays: study.consumption?.days?.length ?? 0,
            productionDays: study.uploadedProductionCurve?.productionFileCurve?.days?.length ?? 0,
            ...missingFields(study),
          },
          global,
        );
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  addClientOptions(
    studies
      .command('set-client <batteryStudyId>')
      .description(
        "Set the client of a saved battery study (step 1 of the app) and save it. A new name also renames the study as the app does " +
          '("Estudio para <client> <date>") unless --keep-title or --name.',
      ),
  )
    .option('--name <title>', 'Study title')
    .option('--keep-title', 'Do not rename the study')
    .action(async (id: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        const study = await invoke(BATTERY_STUDIES.get, global, { id: studyId(id) });
        const changed = applyClient(study, opts);
        if (!changed && !opts.name) throw new InvalidArgumentError('give at least one of --client-name, --surname, --tax-id, --email, --phone, --address, --cups, --name');
        if (opts.name) study.name = opts.name;
        else if ((opts.clientName !== undefined || opts.surname !== undefined) && !opts.keepTitle) {
          const date = String(study.creationTimestamp ?? new Date().toISOString()).split('T')[0];
          study.name = studyTitle(clientFullName(study.clientDetails), date);
        }
        const saved = await invoke(BATTERY_STUDIES.save, global, { id, study });
        output({ batteryStudyId: id, saved: Boolean(saved), name: study.name, clientDetails: study.clientDetails }, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('set-tariff <batteryStudyId>')
    .description(
      'Set the access tariff and the geographical zone of a saved battery study (step 1 of the app) and save it: without them there ' +
        'are no tariff periods and only selfConsumption can be simulated. Tariff by id or name (Spain: 13=2.0TD, 14=3.0TD, 6.1TD…), ' +
        'zone by id or name (Spain: 1=Peninsula, 2=Canarias, 3=Baleares). --contracted sets the contracted power per period (kW; ' +
        'peakShaving needs it; `consumption datadis contract` gives it).',
    )
    .option('--tariff <id|name>', 'Access tariff: 2.0TD, 3.0TD, 6.1TD… or its id')
    .option('--tariff-id <n>', 'Same as --tariff with the id (as `studies set tariff`)')
    .option('--zone <id|name>', 'Geographical zone: peninsula, canarias, baleares… or its id')
    .option('--zone-id <n>', 'Same as --zone with the id')
    .option('--contracted <json>', 'Contracted power per period, kW: {"p1":15,"p2":15,...}', periodValues('--contracted'))
    .option('--market <code>', 'Market for the lookup (default: the study market or es)')
    .action(async (id: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        const tariff = opts.tariff ?? opts.tariffId;
        const zone = opts.zone ?? opts.zoneId;
        if (tariff === undefined && zone === undefined && !opts.contracted) {
          throw new InvalidArgumentError('give --tariff, --zone or --contracted');
        }
        const study = await invoke(BATTERY_STUDIES.get, global, { id: studyId(id) });
        const market = String(opts.market ?? study.market ?? 'es').toLowerCase();
        // Zone without tariff: still the first zone of the market by default only if the study has none.
        const ref = await tariffAndZone(global, market, tariff !== undefined ? String(tariff) : undefined, zone !== undefined ? String(zone) : undefined);
        if (ref.atrTariff) {
          study.atrTariff = ref.atrTariff;
          // The app: more than 3 periods → three-phase.
          study.instalationPhaseNumber = (Number(ref.atrTariff.periods) || 3) > 3 ? 'three_phase' : 'single_phase';
          // Prices of periods the new tariff does not have go away, as in the app.
          const n = periodsOf(ref.atrTariff)!;
          for (const [field, max] of [['energyPrices', n.energy], ['powerPrices', n.power], ['contractedPower', n.power]] as const) {
            if (study[field]) for (const k of PERIODS.slice(max)) delete study[field][k];
          }
        }
        if (ref.geographicalZone) study.geographicalZone = ref.geographicalZone;
        if (opts.contracted) study.contractedPower = { ...(study.contractedPower || {}), ...opts.contracted };
        study.market ??= market;
        study.batteriesEnergyBalance = undefined;
        study.batteriesResults = undefined;
        const saved = await invoke(BATTERY_STUDIES.save, global, { id, study });
        output(
          {
            batteryStudyId: id,
            saved: Boolean(saved),
            atrTariff: study.atrTariff ? { idTarifaATR: study.atrTariff.idTarifaATR, nombre: study.atrTariff.nombre, periods: periodsOf(study.atrTariff) } : null,
            geographicalZone: study.geographicalZone ? { idZona: study.geographicalZone.idZona, nombre: study.geographicalZone.nombre } : null,
            contractedPower: study.contractedPower ?? null,
            ...missingFields(study),
          },
          global,
        );
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('set-prices <batteryStudyId>')
    .description(
      'Set the prices of a saved battery study and save it, in the fields the battery engine and the app read: energy per period ' +
        '(€/kWh, without taxes), power per period (€/kW·day) and what the surplus is paid (--excesses-price, €/MWh, ' +
        'economicResults.excessesBuyPrice). Set the tariff first (`set-tariff`): it says how many periods there are.',
    )
    .option('--energy <json>', 'Energy prices, €/kWh: {"p1":0.15,"p2":0.12,...}', periodValues('--energy', { maxHint: { value: 2, message: 'looks like €/MWh: energy prices go in €/kWh (0.15, not 150)' } }))
    .option('--power <json>', 'Power prices, €/kW·day: {"p1":0.08,"p2":0.004,...} (peakShaving)', periodValues('--power', { maxHint: { value: 5, message: 'looks like €/kW·year: power prices go in €/kW·day (yearly / 365)' } }))
    .option('--excesses-price <€/MWh>', 'Price paid for the surplus (compensation), €/MWh', num('--excesses-price'))
    .option('--excesses-mode <mode>', EXCESSES_MODES.join(' | '), oneOf('--excesses-mode', EXCESSES_MODES))
    .option('--taxes <pct>', 'Add taxes (VAT) to the prices, %, as the app\'s "include taxes"; 0 removes them', num('--taxes'))
    .option('--energy-discount <pct>', 'Discount on the energy term, %', num('--energy-discount'))
    .option('--power-discount <pct>', 'Discount on the power term, %', num('--power-discount'))
    .action(async (id: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        const given = ['energy', 'power', 'excessesPrice', 'excessesMode', 'taxes', 'energyDiscount', 'powerDiscount'].filter((k) => opts[k] !== undefined);
        if (!given.length) throw new InvalidArgumentError('give --energy, --power, --excesses-price, --excesses-mode, --taxes or a discount');
        if (opts.excessesPrice !== undefined && opts.excessesPrice > 0 && opts.excessesPrice < 1) {
          throw new InvalidArgumentError(`--excesses-price ${opts.excessesPrice} looks like €/kWh: it goes in €/MWh (0.06 €/kWh = 60)`);
        }
        const study = await invoke(BATTERY_STUDIES.get, global, { id: studyId(id) });
        const warnings: string[] = [];
        const periods = periodsOf(study.atrTariff);
        if (!periods && (opts.energy || opts.power)) warnings.push('the study has no tariff yet: run set-tariff (it also drops prices of periods the tariff does not have)');
        if (opts.energy) {
          if (periods) {
            const extra = Object.keys(opts.energy).filter((k) => PERIODS.indexOf(k as any) >= periods.energy);
            if (extra.length) throw new InvalidArgumentError(`--energy: the tariff ${study.atrTariff?.nombre} has ${periods.energy} energy periods (${extra.join(',')} do not exist)`);
          }
          study.energyPrices = { units: '€/kWh', ...(study.energyPrices || {}), ...opts.energy };
        }
        if (opts.power) {
          if (periods) {
            const extra = Object.keys(opts.power).filter((k) => PERIODS.indexOf(k as any) >= periods.power);
            if (extra.length) throw new InvalidArgumentError(`--power: the tariff ${study.atrTariff?.nombre} has ${periods.power} power periods (${extra.join(',')} do not exist)`);
          }
          study.powerPrices = { units: '€/kW · dia', ...(study.powerPrices || {}), ...opts.power };
        }
        if (opts.excessesPrice !== undefined || opts.excessesMode !== undefined) {
          study.economicResults = { ...(study.economicResults || {}) };
          if (opts.excessesPrice !== undefined) study.economicResults.excessesBuyPrice = opts.excessesPrice;
          if (opts.excessesMode !== undefined) study.economicResults.excessesCompensationMode = opts.excessesMode;
          if (!study.hasSolarInstallation && opts.excessesMode && opts.excessesMode !== 'noInjection') {
            warnings.push('the study has no PV: there is no surplus to compensate');
          }
        }
        if (opts.taxes !== undefined) {
          // The engine and the app read the taxes of the client step.
          study.clientDetails = { ...(study.clientDetails || {}), includeTaxes: opts.taxes > 0, taxesPercentage: opts.taxes };
        }
        if (opts.energyDiscount !== undefined) study.energyPricesDiscount = opts.energyDiscount;
        if (opts.powerDiscount !== undefined) study.powerPricesDiscount = opts.powerDiscount;
        study.batteriesEnergyBalance = undefined;
        study.batteriesResults = undefined;
        const saved = await invoke(BATTERY_STUDIES.save, global, { id, study });
        output(
          {
            batteryStudyId: id,
            saved: Boolean(saved),
            energyPrices: study.energyPrices ?? null,
            powerPrices: study.powerPrices ?? null,
            excesses: {
              mode: study.economicResults?.excessesCompensationMode ?? null,
              priceEurMWh: study.economicResults?.excessesBuyPrice ?? null,
            },
            taxes: study.clientDetails?.includeTaxes ? study.clientDetails.taxesPercentage : 0,
            ...(warnings.length ? { warnings } : {}),
            ...missingFields(study),
          },
          global,
        );
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('save <batteryStudyId>')
    .description('Save the complete battery study from a file (the whole document, as `get --out` writes it). No credit.')
    .requiredOption('--file <study.json>', 'Study JSON (- for stdin)')
    .option('--state-id <n>', 'Study state of the tenant', num('--state-id', { min: 1, integer: true }))
    .action(async (id: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        output(await invoke(BATTERY_STUDIES.save, global, { id: studyId(id), study: readJson(opts.file), stateId: opts.stateId }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('set-curves <batteryStudyId>')
    .description(
      'Put real hourly curves in a saved battery study and save it: --consumption (home consumption) and, with PV, --production ' +
        '(sets hasSolarInstallation and the uploaded production curve). Files from `consumption datadis curve --out` or ' +
        '`consumption plant-curves --out-dir`. The app picks the change up on reload (Alexandria: sync_study).',
    )
    .option('--consumption <file>', 'Consumption curve file')
    .option('--production <file>', 'PV production curve file')
    .option('--no-solar', 'Mark the study as without PV (removes the uploaded production)')
    .action(async (id: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        if (!opts.consumption && !opts.production && opts.solar !== false) {
          throw new InvalidArgumentError('give --consumption, --production or --no-solar');
        }
        const study = await invoke(BATTERY_STUDIES.get, global, { id: studyId(id) });
        // Where each curve comes from: the app warns when part of the hourly split is estimated.
        const sources: Record<string, unknown> = { ...(study.curveSources ?? {}) };
        if (opts.consumption) {
          const f = curveFileFrom(opts.consumption);
          study.consumption = f.curve;
          // The app shows an imported curve under "import consumption curve", not the empty consumption by period.
          study.consumptionIntroductionMode = IMPORTED_CONSUMPTION_MODE;
          sources.consumption = curveSourceOf(f.source, f.curve.days);
        }
        if (opts.production) {
          const f = curveFileFrom(opts.production);
          study.hasSolarInstallation = true;
          study.uploadedProductionCurve = { ...(study.uploadedProductionCurve || {}), productionFileCurve: f.curve };
          sources.production = curveSourceOf(f.source, f.curve.days);
        } else if (opts.solar === false) {
          study.hasSolarInstallation = false;
          study.uploadedProductionCurve = undefined;
          sources.production = undefined;
        }
        for (const k of Object.keys(sources)) if (sources[k] === undefined) delete sources[k];
        study.curveSources = sources;
        // The results depend on the curves: the app recalculates them.
        study.batteriesEnergyBalance = undefined;
        study.batteriesResults = undefined;
        const saved = await invoke(BATTERY_STUDIES.save, global, { id, study });
        output(
          {
            batteryStudyId: id,
            saved: Boolean(saved),
            hasSolarInstallation: study.hasSolarInstallation,
            consumptionDays: study.consumption?.days?.length ?? 0,
            productionDays: study.uploadedProductionCurve?.productionFileCurve?.days?.length ?? 0,
            ...(Object.values<any>(sources).some((x) => x?.synthetic?.syntheticDays || x?.synthetic?.partialDays)
              ? { estimatedHours: 'part of the hourly split is estimated: the app shows it on the study; tell the user' }
              : {}),
          },
          global,
        );
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('set-battery <batteryStudyId>')
    .description(
      'Choose the battery of a saved battery study and save it: a battery of the inventory (import a catalogue one first with ' +
        '`suntropy inventory catalog import batteries <catalogId>`), its capacity for modular batteries and, optionally, the management ' +
        'strategy. The app recalculates the results when the study is opened (Alexandria: sync_battery_study).',
    )
    .requiredOption('--battery-id <n>', 'Battery of the inventory', num('--battery-id', { min: 1, integer: true }))
    .option('--capacity <kWh>', 'Capacity to use (modular batteries: one of its availableCapacities)', num('--capacity'))
    .option('--strategy <name>', BATTERY_STRATEGIES.filter((s) => s !== 'optimal').join(' | '),
      oneOf('--strategy', ['selfConsumption', 'timeOfUse', 'solarTimeOfUse', 'peakShaving'] as const))
    .option('--cost <€>', 'Total installed cost, € (payback and the budget of the study, as typing the total in the app)', num('--cost'))
    .action(async (id: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        const cfg = RESOURCES.find((r) => r.name === 'batteries')!;
        const found: any = await invoke(inventoryOps(cfg).get, global, { id: String(opts.batteryId) });
        if (!found) {
          throw new InvalidArgumentError(
            `battery ${opts.batteryId} not found in the inventory (check \`suntropy inventory batteries get ${opts.batteryId}\`; ` +
              'a catalogue battery has to be imported first: `suntropy inventory catalog import batteries <catalogId>`)',
          );
        }
        // The v2 inventory names the id `id`; the study (and the app) read `batteryId`.
        const battery = { ...found, batteryId: found.batteryId ?? found.id ?? opts.batteryId };
        const study = await invoke(BATTERY_STUDIES.get, global, { id: studyId(id) });
        const capacity = opts.capacity ?? (battery.isModular ? undefined : battery.capacity);
        if (battery.isModular && capacity === undefined) {
          throw new InvalidArgumentError('this battery is modular: give --capacity (one of its availableCapacities)');
        }
        study.batteriesConfiguration = {
          initialCapacityPercentage: 100,
          maxCapacityPercentage: 100,
          minCapacityPercentage: 0,
          ...(study.batteriesConfiguration || {}),
          batteries: battery,
          capacity,
          includedModules: [],
          ...(opts.strategy ? { strategy: opts.strategy } : {}),
          ...(opts.cost !== undefined ? { cost: { value: opts.cost, units: '€' } } : {}),
        };
        if (opts.cost !== undefined) {
          study.economicResults = { ...(study.economicResults || {}), totalCost: opts.cost, totalCostExternalyCalculated: true, yearlyEconomicBalance: undefined };
        }
        study.batteriesEnergyBalance = undefined;
        study.batteriesResults = undefined;
        const saved = await invoke(BATTERY_STUDIES.save, global, { id, study });
        output(
          {
            batteryStudyId: id,
            saved: Boolean(saved),
            battery: { batteryId: battery.batteryId, name: battery.name, capacityKwh: capacity },
            strategy: study.batteriesConfiguration.strategy ?? null,
            ...(opts.cost !== undefined ? { cost: opts.cost } : {}),
            ...(study.batteriesConfiguration.strategy ? {} : { warning: 'no strategy chosen: give --strategy (the one `simulate` recommends)' }),
          },
          global,
        );
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('simulate')
    .description(
      'Simulate a battery over the study year with every strategy and print the annual savings of each one, the strategy the app ' +
        'would choose and its key figures. Without tariff periods (atrTariff + geographicalZone in the study) only selfConsumption works. ' +
        'Source: a battery study (--study), a solar study (--solar-study) or a file.',
    )
    .option('--study <batteryStudyId>', 'Saved battery study')
    .option('--solar-study <solarStudyId>', SOLAR_STUDY_SOURCE)
    .option('--file <study.json>', 'Study JSON (alone, or overriding the saved study)')
    .option('--battery-id <n>', 'Battery of the inventory (default: the one of the study)', num('--battery-id', { min: 1, integer: true }))
    .option('--capacity <kWh>', 'Capacity: modular battery or a theoretical one without --battery-id', num('--capacity'))
    .option('--cost <€>', 'Total battery cost, for payback', num('--cost'))
    .option('--strategies <list>', `Comma-separated subset of ${BATTERY_STRATEGIES.join(', ')}`)
    .option('--full', 'Print the whole simulation (KPIs of every strategy, typical days, curves)')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        const strategies = opts.strategies
          ? String(opts.strategies)
              .split(',')
              .map((s) => oneOf('--strategies', BATTERY_STRATEGIES)(s.trim()))
          : undefined;
        const battery =
          opts.batteryId !== undefined || opts.capacity !== undefined
            ? { batteryId: opts.batteryId, capacityKwh: opts.capacity, cost: opts.cost }
            : undefined;
        const r = await invoke(BATTERIES.simulate, global, { ...sourceOf(opts), battery, strategies });
        output(opts.full ? r : simulationSummary(r), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('optimize')
    .description(
      'Find the right battery. --mode capacity (default) simulates theoretical batteries, picks the capacity and lists inventory ' +
        'batteries of that capacity (-10 %/+25 %) or, with none, three catalogue suggestions (import one with ' +
        '`suntropy inventory catalog import batteries <catalogId>`). --mode inventory ranks the inventory batteries. ' +
        '--goal maximize (default): the smallest capacity reaching 98 % of the best value (payback: the shortest); ' +
        '--goal meet --threshold n: the smallest that meets it. annualSavings and payback compare every strategy and keep the best ' +
        '(never optimal). Heavy on the server: a year with tariff periods takes 10-20 s or more; run it once per study (not in a loop) and ' +
        'use --study <batteryStudyId> rather than --file. Source: a battery study (--study), a solar study (--solar-study) or a file.',
    )
    .option('--study <batteryStudyId>', 'Saved battery study')
    .option('--solar-study <solarStudyId>', SOLAR_STUDY_SOURCE)
    .option('--file <study.json>', 'Study JSON (alone, or overriding the saved study)')
    .option('--criterion <name>', BATTERY_CRITERIA.join(' | '), oneOf('--criterion', BATTERY_CRITERIA), 'annualSavings')
    .option('--goal <goal>', 'maximize | meet', oneOf('--goal', ['maximize', 'meet'] as const), 'maximize')
    .option('--threshold <n>', 'With --goal meet: €/year, years, % or days', num('--threshold'))
    .option('--mode <mode>', 'capacity | inventory', oneOf('--mode', ['capacity', 'inventory'] as const), 'capacity')
    .option('--search-catalog <when>', 'whenNoMatch | always | never', oneOf('--search-catalog', ['whenNoMatch', 'always', 'never'] as const))
    .option('--country <iso2>', 'Country for catalogue availability (default ES)')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        if (opts.goal === 'meet' && opts.threshold === undefined) throw new InvalidArgumentError('--goal meet needs --threshold');
        const r: any = await invoke(BATTERIES.optimize, global, {
          ...sourceOf(opts),
          criterion: opts.criterion,
          goal: opts.goal,
          threshold: opts.threshold,
          mode: opts.mode,
          searchCatalog: opts.searchCatalog,
          country: opts.country,
        });
        // The curve of every capacity is long; keep it out unless asked with --format json --fields points.
        const { points, ...rest } = r ?? {};
        output(global.fields?.includes('points') ? r : { ...rest, capacitiesTried: points?.length }, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });
}

/** Seconds between the progress lines of `plant-curves` on stderr. */
export const PLANT_CURVES_HEARTBEAT_S = Number(process.env.SUNTROPY_PROGRESS_INTERVAL_S) || 20;

/**
 * `plant-curves` is one request that reads the manufacturer a month at a time: a year takes from under a minute to
 * a few minutes. With more than a month, say so on stderr (JSON lines; stdout keeps only the result) and keep saying
 * it is still working, so an agent polling a log under nohup knows it has not hung. Nothing with --quiet.
 */
function plantCurvesProgress(global: { quiet?: boolean }, plantId: string, from: string, to: string, fill: boolean): () => void {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  if (global.quiet || !(days > 31)) return () => undefined;
  const started = Date.now();
  const line = (o: Record<string, unknown>) => process.stderr.write(JSON.stringify({ progress: 'plant-curves', plantId, ...o }) + '\n');
  line({
    status: 'started',
    days,
    monthsToRead: Math.ceil(days / 30.4),
    note:
      'one month per manufacturer read: a year can take 1-4 min' +
      (fill ? ' (more with --fill synthetic)' : '') +
      '. In a sandbox with a time limit run it in the background (nohup … > log 2>&1 &) and poll the log; the result is the last line of stdout.',
  });
  const timer = setInterval(() => line({ status: 'working', elapsedSeconds: Math.round((Date.now() - started) / 1000) }), PLANT_CURVES_HEARTBEAT_S * 1000);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    line({ status: 'done', elapsedSeconds: Math.round((Date.now() - started) / 1000) });
  };
}

/** `consumption datadis …` and `consumption plant-curves`: real curves for a study. */
export function registerRealCurveCommands(consumption: Command): void {
  const datadis = consumption
    .command('datadis')
    .description(
      'Consumption measured by the meter, from the Datadis account connected in Suntropy Connect. A customer supply needs their NIF ' +
        '(--authorized-nif) and their authorisation in datadis.es. Distributors publish with a few days of delay; Datadis keeps ~2 years.',
    );

  datadis
    .command('supplies')
    .description('Supplies (CUPS) the Datadis account can read; use the returned id as --supply')
    .option('--authorized-nif <nif>', "A customer's NIF (their supplies, once they authorised the account)")
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(consumption);
        output(await invoke(REAL_CURVES.datadisSupplies, global, { authorizedNif: opts.authorizedNif }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  datadis
    .command('contract')
    .description('Contract of a supply: tariff, contracted power per period, distributor')
    .requiredOption('--supply <id>', 'Supply id (from `supplies`) or CUPS')
    .option('--authorized-nif <nif>', "Holder's NIF, with a bare CUPS")
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(consumption);
        output(await invoke(REAL_CURVES.datadisContract, global, { supply: opts.supply, authorizedNif: opts.authorizedNif }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  datadis
    .command('curve')
    .description(
      'Hourly curve of a supply (up to 400 days; default the last year) in the curve format of studies. measure consumption (default) ' +
        'is what the home consumes: grid import plus self-consumption when the distributor reports it. With --out the curve goes to the ' +
        'file and only a summary is printed (use the file with `battery-studies set-curves --consumption`).',
    )
    .requiredOption('--supply <id>', 'Supply id (from `supplies`) or CUPS')
    .option('--authorized-nif <nif>', "Holder's NIF, with a bare CUPS")
    .option('--from <YYYY-MM-DD>', 'First day', date('--from'))
    .option('--to <YYYY-MM-DD>', 'Last day, inclusive', date('--to'))
    .option('--measure <name>', DATADIS_MEASURES.join(' | '), oneOf('--measure', DATADIS_MEASURES), 'consumption')
    .option('--out <file>', 'Write the curve ({days}) to this file')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(consumption);
        const r: any = await invoke(REAL_CURVES.datadisCurve, global, {
          supply: opts.supply,
          authorizedNif: opts.authorizedNif,
          from: opts.from,
          to: opts.to,
          measure: opts.measure,
        });
        if (!opts.out) return output(r, global);
        writeJson(opts.out, {
          days: r.days,
          source: { origin: 'datadis', supply: opts.supply, measure: opts.measure, from: r.from ?? opts.from, to: r.to ?? opts.to },
        });
        const { days, ...summary } = r;
        output({ file: opts.out, days: days?.length ?? 0, ...summary }, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  consumption
    .command('plant-curves <plantId>')
    .description(
      'Hourly curves of a plant monitored in Suntropy Connect (up to 400 days) in the curve format of studies: consumption, pv_yield and, ' +
        'if measured, grid and battery flows. Read a month at a time (~13 reads for a year, same quotas as `connect energy`): a year takes ' +
        '1-4 min, so in a sandbox with a time limit run it in the background (nohup … > log 2>&1 &) and poll the log; with more than a ' +
        'month it prints progress lines on stderr (not with --quiet). With --out-dir ' +
        'each metric goes to <metric>.json and only a summary is printed. With --fill synthetic the hours without data of consumption ' +
        'and pv_yield are rebuilt from the real daily totals (each day adds up to its measured total; real hours are kept): use it when ' +
        'the brand cannot give a year by hour (Huawei: no hourly consumption and a small daily quota) and tell the user which days ' +
        'are estimated (`synthetic` in each curve, `syntheticNote`).',
    )
    .requiredOption('--from <YYYY-MM-DD>', 'First day', date('--from'))
    .requiredOption('--to <YYYY-MM-DD>', 'Last day, inclusive', date('--to'))
    .option('--metrics <list>', `Comma-separated: ${PLANT_CURVE_METRICS.join(', ')}`, 'consumption,pv_yield')
    .option('--fill <mode>', 'synthetic: rebuild the missing hours of consumption and pv_yield from the real daily totals')
    .option('--lat <deg>', 'With --fill synthetic: plant latitude, when the manufacturer has no coordinates')
    .option('--lon <deg>', 'With --fill synthetic: plant longitude')
    .option('--out-dir <dir>', 'Write each curve to <dir>/<metric>.json')
    .action(async (plantId: string, opts) => {
      try {
        const global = getGlobalOpts(consumption);
        for (const m of String(opts.metrics).split(',')) oneOf('--metrics', PLANT_CURVE_METRICS)(m.trim());
        if (opts.fill !== undefined) oneOf('--fill', ['synthetic'])(opts.fill);
        if ((opts.lat === undefined) !== (opts.lon === undefined)) throw new Error('--lat and --lon go together');
        const coord = (v: unknown, max: number, name: string) => {
          if (v === undefined) return undefined;
          const n = Number(v);
          if (!Number.isFinite(n) || Math.abs(n) > max) throw new Error(`${name} must be a number between -${max} and ${max}`);
          return n;
        };
        const latitude = coord(opts.lat, 90, '--lat');
        const longitude = coord(opts.lon, 180, '--lon');
        if (latitude !== undefined && !opts.fill) throw new Error('--lat/--lon only apply with --fill synthetic');
        const stopProgress = plantCurvesProgress(global, plantId, opts.from, opts.to, Boolean(opts.fill));
        let r: any;
        try {
          r = await invoke(REAL_CURVES.plantCurves, global, {
            plantId,
            from: opts.from,
            to: opts.to,
            metrics: opts.metrics,
            ...(opts.fill ? { fill: opts.fill } : {}),
            ...(latitude !== undefined ? { latitude, longitude } : {}),
          });
        } finally {
          stopProgress();
        }
        if (!opts.outDir) return output(r, global);
        mkdirSync(opts.outDir, { recursive: true });
        const curves: Record<string, unknown> = {};
        for (const [metric, curve] of Object.entries<any>(r.curves ?? {})) {
          if (curve?.available === false) {
            curves[metric] = { available: false, note: curve.note };
            continue;
          }
          const file = join(opts.outDir, `${metric}.json`);
          writeJson(file, {
            days: curve.days,
            // set-curves keeps it in the study, so the app can say which hours are estimated.
            source: {
              origin: 'monitoring',
              plantId,
              from: r.from,
              to: r.to,
              ...(curve.synthetic ? { synthetic: curve.synthetic, ...(r.syntheticNote ? { note: r.syntheticNote } : {}) } : {}),
            },
          });
          curves[metric] = {
            file,
            days: curve.days?.length ?? 0,
            totalKwh: curve.totalKwh,
            missingHours: curve.missingHours,
            ...(curve.synthetic ? { synthetic: curve.synthetic } : {}),
          };
        }
        const extra = Object.fromEntries(
          ['partial', 'missingDays', 'daysFromCache', 'retryAfterSeconds', 'synthetic', 'syntheticNote'].filter((k) => r[k] !== undefined).map((k) => [k, r[k]]),
        );
        output({ plantId, from: r.from, to: r.to, ...extra, curves, notes: r.notes }, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });
}
