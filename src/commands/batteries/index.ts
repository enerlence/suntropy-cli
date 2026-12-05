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
      'Battery (storage) studies: consumers with or without PV. Create and save them, put real curves in them ' +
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
    .description('Get the complete battery study. With --out, write it to a file (curves included) and print a summary')
    .option('--out <file>', 'Write the study JSON to this file')
    .action(async (id: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        const study = await invoke(BATTERY_STUDIES.get, global, { id: studyId(id) });
        if (opts.out) {
          writeJson(opts.out, study);
          output(
            {
              file: opts.out,
              _id: study._id,
              name: study.name,
              hasSolarInstallation: study.hasSolarInstallation,
              consumptionDays: study.consumption?.days?.length ?? 0,
              productionDays: study.uploadedProductionCurve?.productionFileCurve?.days?.length ?? 0,
              battery: study.batteriesConfiguration?.batteries?.name ?? null,
              capacity: study.batteriesConfiguration?.capacity ?? study.batteriesConfiguration?.batteries?.capacity ?? null,
              strategy: study.batteriesConfiguration?.strategy ?? null,
            },
            global,
          );
        } else output(study, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('create')
    .description(
      'Create a battery study from a JSON file (spends one credit, like the app). Minimum: clientDetails and hasSolarInstallation; ' +
        'add consumption and, with PV, uploadedProductionCurve.productionFileCurve. Output: the metadata (batteryStudyId).',
    )
    .requiredOption('--file <study.json>', 'Study JSON (- for stdin)')
    .option('--state-id <n>', 'Study state of the tenant', num('--state-id', { min: 1, integer: true }))
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        const study = readJson(opts.file);
        output(await invoke(BATTERY_STUDIES.create, global, { study: { studyMode: 'battery', ...study }, stateId: opts.stateId }), global);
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
    .action(async (id: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        const cfg = RESOURCES.find((r) => r.name === 'batteries')!;
        const found: any = await invoke(inventoryOps(cfg).get, global, { id: String(opts.batteryId) });
        if (!found) throw new InvalidArgumentError(`battery ${opts.batteryId} not found in the inventory`);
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
        };
        study.batteriesEnergyBalance = undefined;
        study.batteriesResults = undefined;
        const saved = await invoke(BATTERY_STUDIES.save, global, { id, study });
        output(
          {
            batteryStudyId: id,
            saved: Boolean(saved),
            battery: { batteryId: battery.batteryId, name: battery.name, capacityKwh: capacity },
            strategy: study.batteriesConfiguration.strategy ?? null,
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
        '(never optimal). Takes a few seconds per capacity or battery. Source: a battery study (--study), a solar study (--solar-study) or a file.',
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
        'if measured, grid and battery flows. Read a month at a time (~13 reads for a year, same quotas as `connect energy`). With --out-dir ' +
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
        const r: any = await invoke(REAL_CURVES.plantCurves, global, {
          plantId,
          from: opts.from,
          to: opts.to,
          metrics: opts.metrics,
          ...(opts.fill ? { fill: opts.fill } : {}),
          ...(latitude !== undefined ? { latitude, longitude } : {}),
        });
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
