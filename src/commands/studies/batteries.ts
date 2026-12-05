/**
 * The battery integrated in a solar study (`activeBatteries` +
 * `batteriesConfiguration`): what the app shows in the battery step of the
 * study. Not a battery study (`battery-studies`), which is a different
 * document for consumers with or without PV.
 *
 * `studies batteries get|set|remove` work on a saved study through the API
 * (the server reads the inventory battery, recalculates the results with it
 * and saves a revision). `studies set batteries --file` (builder.ts) writes the
 * same configuration in a local study file with the helpers of this file.
 */
import { Command, InvalidArgumentError } from 'commander';
import { handleApiError, assertStudyObjectId } from '../../client.js';
import { invoke, type GlobalOptions } from '../../api/core.js';
import { BATTERY_STRATEGIES, SOLAR_STUDY_BATTERY, type SolarStudyBatteryInput } from '../../api/ops/batteries.js';
import { inventoryOps } from '../../api/ops/inventory.js';
import { resourceByName } from '../inventory/resources.js';
import { output, outputError, type OutputOptions } from '../../output.js';

type Json = Record<string, any>;

export function positiveNumber(name: string, { min = 0, max = Infinity, integer = false } = {}) {
  return (value: string): number => {
    const n = Number(String(value).replace(',', '.'));
    if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
      throw new InvalidArgumentError(`${name} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max}`);
    }
    return n;
  };
}

export function strategyArg(value: string): string {
  if (!(BATTERY_STRATEGIES as readonly string[]).includes(value)) {
    throw new InvalidArgumentError(`--strategy must be one of ${BATTERY_STRATEGIES.join(', ')}`);
  }
  return value;
}

/** `--modules 5:2,2.5:1` → [{capacityOfModule: 5, quantity: 2}, {capacityOfModule: 2.5, quantity: 1}] */
export function modulesArg(value: string): { capacityOfModule: number; quantity: number }[] {
  const modules = String(value)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [cap, qty = '1'] = part.split(':');
      const capacityOfModule = Number(cap);
      const quantity = Number(qty);
      if (!Number.isFinite(capacityOfModule) || capacityOfModule <= 0 || !Number.isInteger(quantity) || quantity < 1) {
        throw new InvalidArgumentError('--modules is a list of <kWh of the module>:<quantity>, e.g. 5:2,2.5:1');
      }
      return { capacityOfModule, quantity };
    });
  if (!modules.length) throw new InvalidArgumentError('--modules is empty');
  return modules;
}

/** The options every battery command shares (set on a saved study or on a local file). */
export function addBatteryConfigOptions(cmd: Command): Command {
  return cmd
    .option('--battery-id <n>', 'Battery of the inventory (import a catalogue one first: `suntropy inventory catalog import batteries <catalogId>`)',
      positiveNumber('--battery-id', { min: 1, integer: true }))
    .option('--capacity <kWh>', 'Capacity to use (modular batteries: one of its availableCapacities)', positiveNumber('--capacity'))
    .option('--modules <list>', 'Modular battery by modules: <kWh of the module>:<quantity>, comma-separated (e.g. 5:2,2.5:1)', modulesArg)
    .option('--cost <€>', 'Total battery cost (€), for the economic balance and the payback', positiveNumber('--cost'))
    .option('--strategy <name>', BATTERY_STRATEGIES.join(' | ') + ' (default: selfConsumption with PV)', strategyArg)
    .option('--solar-forecast', 'solarTimeOfUse: the inverter has a weather forecast (default)')
    .option('--no-solar-forecast', 'solarTimeOfUse: no weather forecast')
    .option('--allow-grid-charging', 'Charge from the grid when it pays (timeOfUse, peakShaving, optimal; default)')
    .option('--no-allow-grid-charging', 'Never charge from the grid')
    .option('--discharge-in-mid-periods', 'timeOfUse: also discharge in the mid periods (default)')
    .option('--no-discharge-in-mid-periods', 'timeOfUse: discharge only in the peak periods')
    .option('--backup-reserve <pct>', 'Reserve kept for blackouts, % of the capacity', positiveNumber('--backup-reserve', { max: 100 }))
    .option('--peak-shaving-margin <pct>', 'peakShaving: margin over the hourly peak, % (default 10)', positiveNumber('--peak-shaving-margin', { max: 100 }))
    .option('--min-contracted-power <kW>', 'peakShaving: minimum contracted power, kW', positiveNumber('--min-contracted-power'));
}

/** The management options of the parsed flags (only the ones given). */
export function batteryOptionsOf(opts: Json): NonNullable<SolarStudyBatteryInput['options']> {
  const o: Json = {
    solarForecast: opts.solarForecast,
    allowGridCharging: opts.allowGridCharging,
    dischargeInMidPeriods: opts.dischargeInMidPeriods,
    backupReservePercentage: opts.backupReserve,
    peakShavingMarginPercentage: opts.peakShavingMargin,
    minContractedPowerKw: opts.minContractedPower,
  };
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/** The PUT body of `studies batteries set` from the parsed flags. */
export function batteryInputOf(opts: Json): SolarStudyBatteryInput {
  const options = batteryOptionsOf(opts);
  const input: Json = {
    batteryId: opts.batteryId,
    capacityKwh: opts.capacity,
    modules: opts.modules,
    cost: opts.cost,
    strategy: opts.strategy,
    ...(Object.keys(options).length ? { options } : {}),
  };
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as SolarStudyBatteryInput;
}

/** A battery of the inventory with the fields the study (and the app) read. */
export async function inventoryBattery(global: GlobalOptions, batteryId: number): Promise<Json> {
  const found: any = await invoke(inventoryOps(resourceByName('batteries')).get, global, { id: String(batteryId) });
  if (!found || typeof found !== 'object') throw new InvalidArgumentError(`battery ${batteryId} not found in the inventory`);
  let availableCapacities = found.availableCapacities;
  if (typeof availableCapacities === 'string') {
    try {
      availableCapacities = JSON.parse(availableCapacities || '[]');
    } catch {
      availableCapacities = [];
    }
  }
  // The v2 inventory names the id `id`; the study (and the app) read `batteryId`.
  return { ...found, batteryId: found.batteryId ?? found.id ?? batteryId, ...(availableCapacities !== undefined ? { availableCapacities } : {}) };
}

/**
 * The `batteriesConfiguration` the app keeps for a battery: the inventory
 * battery, the capacity (modules or a chosen capacity for modular batteries),
 * the cost and the management strategy and options.
 */
export function batteriesConfigurationOf(previous: Json | undefined, battery: Json | undefined, opts: Json): Json {
  const prev: Json = { initialCapacityPercentage: 100, maxCapacityPercentage: 100, minCapacityPercentage: 0, ...(previous || {}) };
  // Old CLI fields the app never read.
  delete prev.batteryId;
  delete prev.batteriesNumber;
  const next: Json = { ...prev };
  if (battery) {
    next.batteries = battery;
    next.includedModules = [];
    next.capacity = undefined;
  }
  const current = next.batteries as Json | undefined;
  if (!current) throw new InvalidArgumentError('the study has no battery yet: give --battery-id');
  if (opts.modules) {
    next.includedModules = opts.modules;
    next.capacity = (opts.modules as { capacityOfModule: number; quantity: number }[]).reduce((t, m) => t + m.capacityOfModule * m.quantity, 0);
  } else if (opts.capacity !== undefined) {
    next.capacity = opts.capacity;
  } else if (next.capacity === undefined) {
    if (current.isModular) throw new InvalidArgumentError('this battery is modular: give --capacity (one of its availableCapacities) or --modules');
    next.capacity = current.capacity;
  }
  if (opts.cost !== undefined) next.cost = { value: opts.cost, units: '€' };
  if (opts.strategy) next.strategy = opts.strategy;
  Object.assign(next, batteryOptionsOf(opts));
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  return next;
}

function getGlobalOpts(cmd: Command): OutputOptions & Record<string, any> {
  let root = cmd;
  while (root.parent) root = root.parent;
  return root.opts() as any;
}

const INTEGRATED =
  'The battery integrated in a saved SOLAR study (activeBatteries + batteriesConfiguration: the battery step of the study in the app), ' +
  'not a separate battery study (`battery-studies`). The server recalculates the study results with the battery and saves a new revision; ' +
  'an open editor that follows the study (Alexandria: follow_study) loads it by itself.';

export function registerStudyBatteryCommands(studies: Command): void {
  const batteries = studies
    .command('batteries')
    .summary('Battery integrated in a saved solar study (not a battery study): get, set, remove')
    .description(`${INTEGRATED} Commands: get, set, remove.`);

  batteries
    .command('get <studyId>')
    .summary('Battery of a saved solar study and its KPIs without/with it')
    .description(`Battery of a saved solar study: the inventory battery, capacity, strategy and the KPIs without and with it. ${INTEGRATED}`)
    .action(async (id: string) => {
      try {
        const global = getGlobalOpts(studies);
        output(await invoke(SOLAR_STUDY_BATTERY.get, global, { id: assertStudyObjectId(id) }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  addBatteryConfigOptions(
    batteries
      .command('set <studyId>')
      .summary('Put or change the battery of a saved solar study and recalculate it')
      .description(
        `Put or change the battery of a saved solar study and recalculate it. ${INTEGRATED} ` +
          'Without --battery-id it changes the current battery (capacity, cost, strategy, options). ' +
          'To compare batteries first: `battery-studies simulate|optimize --solar-study <studyId>`. ' +
          'Example: suntropy studies batteries set <studyId> --battery-id 5 --strategy timeOfUse --cost 4500',
      ),
  ).action(async (id: string, opts) => {
    try {
      const global = getGlobalOpts(studies);
      const battery = batteryInputOf(opts);
      if (!Object.keys(battery).length) throw new InvalidArgumentError('give --battery-id or what to change (--capacity, --modules, --cost, --strategy, options)');
      if (battery.capacityKwh !== undefined && battery.modules) throw new InvalidArgumentError('--capacity and --modules go apart (the modules give the capacity)');
      output(await invoke(SOLAR_STUDY_BATTERY.set, global, { id: assertStudyObjectId(id), battery }), global);
    } catch (err) {
      outputError(handleApiError(err));
    }
  });

  batteries
    .command('remove <studyId>')
    .summary('Take the battery out of a saved solar study and recalculate it')
    .description(`Take the battery out of a saved solar study (activeBatteries off) and recalculate it without it. ${INTEGRATED}`)
    .action(async (id: string) => {
      try {
        const global = getGlobalOpts(studies);
        output(await invoke(SOLAR_STUDY_BATTERY.remove, global, { id: assertStudyObjectId(id) }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });
}
