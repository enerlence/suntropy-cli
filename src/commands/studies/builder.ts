import { Command, Option } from 'commander';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { v4 } from 'uuid';
import { handleApiError, assertFound, assertStudyObjectId } from '../../client.js';
import { invoke } from '../../api/core.js';
import { STUDIES } from '../../api/ops/studies.js';
import { REFERENCE } from '../../api/ops/reference.js';
import { KITS, inventoryOps } from '../../api/ops/inventory.js';
import { resourceByName } from '../inventory/resources.js';
import { addBatteryConfigOptions, batteriesConfigurationOf, inventoryBattery } from './batteries.js';
import { alignProductionToConsumption, curveDateRange, dateMismatchWarning, productionRequestDates } from './production-dates.js';
import { loadConfig, getActiveProfile } from '../../config.js';
import { output, outputError, type OutputOptions } from '../../output.js';

// ─── Types ───

interface StepsProgress {
  clientDetails: boolean | undefined;
  consumption: boolean | undefined;
  surfacesSelector: boolean | undefined;
  production: boolean | undefined;
  results: boolean | undefined;
  economicBalance: boolean | undefined;
}

interface SolarStudyProgress {
  stepsProgress: StepsProgress;
  stepsUpdates: Record<string, boolean | undefined>;
  editingSolarStudy: boolean;
  lastStateUpdateMomentMS: number;
}

interface ByPeriodValues {
  p1?: number;
  p2?: number;
  p3?: number;
  p4?: number;
  p5?: number;
  p6?: number;
  [key: string]: number | undefined;
}

type Study = Record<string, unknown>;

// ─── Study defaults (replicates SolarStudy constructor) ───

function createDefaultStudy(name?: string): Study {
  const now = new Date();
  const dateStr = now.toISOString().split('T')[0];
  return {
    id: v4(),
    surfaces: undefined,
    clientDetails: {
      identifier: undefined,
      sector: undefined,
      email: undefined,
      cups: undefined,
      phoneNumber: undefined,
      address: undefined,
      instalationLocation: undefined,
      region: undefined,
      subregion: undefined,
      addressCode: undefined,
      dniOrCif: undefined,
      includeTaxes: false,
      taxesPercentage: 0,
    },
    location: undefined,
    atrTariff: undefined,
    geographicalZone: undefined,
    energyPrices: { units: '€/kWh' },
    contractedPower: {},
    powerPrices: { units: '€/kW · dia' },
    results: undefined,
    consumptionIntroductionMode: 'periods',
    peakPowerIntroductionMode: 'solarKit',
    instalationPhaseNumber: 'single_phase',
    peakPowerOptimizationMethod: {
      maxNumberOfOverproductionMonths: 3,
    },
    useAlternativePrices: false,
    economicResults: {
      guaranteeProductionPercentage: 85,
      inflation: 3,
      instalationLifeTime: 25,
      commercialFeePercentage: 85,
      instalationFinancingPercentage: 0,
      taxesPercentage: 21,
      includeTaxes: false,
      margen: 0,
    },
    creationTimestamp: dateStr,
    solarStudyProgress: {
      stepsProgress: {
        clientDetails: undefined,
        consumption: undefined,
        economicBalance: undefined,
        production: undefined,
        results: undefined,
        surfacesSelector: undefined,
      },
      stepsUpdates: {
        clientDetails: false,
        consumption: false,
        economicBalance: false,
        production: false,
        results: false,
        surfacesSelector: false,
      },
      editingSolarStudy: false,
      lastStateUpdateMomentMS: now.getTime(),
    } as SolarStudyProgress,
    activeBatteries: false,
    batteriesConfiguration: {
      initialCapacityPercentage: 100,
      maxCapacityPercentage: 100,
      minCapacityPercentage: 0,
    },
    layout: 'v2',
    lastStateUpdateMomentMS: now.getTime(),
    name: name || `Estudio Solar ${dateStr}`,
    notes: undefined,
    market: 'es',
  };
}

// ─── Auto-validation engine (replicates frontend step conditions) ───

function checkByPeriodCompletion(periodNumber: number, element: ByPeriodValues | undefined): boolean {
  if (!element) return false;
  let assigned = 0;
  for (let i = 1; i <= 6; i++) {
    const val = element['p' + i];
    if (val !== undefined && val !== null && !isNaN(val)) {
      assigned++;
    }
  }
  return assigned >= periodNumber;
}

function evaluateSteps(study: Study): { stepsProgress: StepsProgress; missing: Record<string, string> } {
  const missing: Record<string, string> = {};

  // --- clientDetails ---
  const atrTariff = study.atrTariff as { periods?: number } | undefined;
  const energyPrices = study.energyPrices as ByPeriodValues | undefined;
  const geographicalZone = study.geographicalZone as Record<string, unknown> | undefined;
  const market = study.market as string | undefined;
  const extraCostPrice = study.extraCostPrice as ByPeriodValues | undefined;

  let clientDetailsComplete = true;
  if (!atrTariff) {
    clientDetailsComplete = false;
    missing.clientDetails = 'Needs atrTariff (use: studies set tariff)';
  } else if (!checkByPeriodCompletion(atrTariff.periods || 3, energyPrices)) {
    clientDetailsComplete = false;
    missing.clientDetails = `Needs energyPrices with ${atrTariff.periods || 3} periods filled (use: studies set prices)`;
  } else if (!geographicalZone) {
    clientDetailsComplete = false;
    missing.clientDetails = 'Needs geographicalZone (use: studies set tariff --zone-id N)';
  } else if (market === 'pt' && !checkByPeriodCompletion(1, extraCostPrice)) {
    clientDetailsComplete = false;
    missing.clientDetails = 'PT market needs extraCostPrice with 1 period (use: studies set prices --extra-cost-p1 N)';
  }

  // --- consumption ---
  const consumption = study.consumption as { days?: unknown[] } | undefined;
  const consumptionComplete = !!consumption?.days?.length;
  if (!consumptionComplete) {
    missing.consumption = 'Needs consumption curve (use: studies set consumption)';
  }

  // --- surfacesSelector ---
  const surfaces = study.surfaces as unknown[] | undefined;
  const surfacesComplete = !!surfaces?.length;
  if (!surfacesComplete) {
    missing.surfacesSelector = 'Needs at least one surface (use: studies add surface)';
  }

  // --- production ---
  // Requires: at least one surface with production curve AND equipment (panel or kit) selected
  const solarPanel = study.solarPanel as Record<string, unknown> | undefined;
  const solarKit = study.solarKit as Record<string, unknown> | undefined;
  const hasEquipment = !!solarPanel || !!solarKit;
  let hasProductionCurve = false;
  if (surfaces && surfaces.length > 0) {
    for (const s of surfaces) {
      const surf = s as { production?: { days?: unknown[] } };
      if (surf.production?.days?.length) {
        hasProductionCurve = true;
        break;
      }
    }
  }
  const productionComplete = hasProductionCurve && hasEquipment;
  if (!productionComplete) {
    const reasons: string[] = [];
    if (!hasEquipment) reasons.push('no panel or kit selected (use: studies set panel or studies set kit)');
    if (!hasProductionCurve) reasons.push('no surface has a production curve (use: studies calculate production)');
    missing.production = reasons.join('; ');
  }

  // --- results ---
  const results = study.results as Record<string, unknown> | undefined;
  const resultsComplete = results !== undefined;
  if (!resultsComplete) {
    missing.results = 'Results not calculated (use: studies calculate results)';
  }

  // --- economicBalance ---
  const economicResults = study.economicResults as Record<string, unknown> | undefined;
  const economicBalanceComplete =
    economicResults?.margen !== undefined &&
    economicResults?.totalCost !== undefined &&
    results !== undefined;
  if (!economicBalanceComplete) {
    const reasons: string[] = [];
    if (economicResults?.margen === undefined) reasons.push('margen');
    if (economicResults?.totalCost === undefined) reasons.push('totalCost');
    if (!results) reasons.push('results');
    missing.economicBalance = `Needs: ${reasons.join(', ')} (use: studies set economics)`;
  }

  return {
    stepsProgress: {
      clientDetails: clientDetailsComplete,
      consumption: consumptionComplete,
      surfacesSelector: surfacesComplete,
      production: productionComplete,
      results: resultsComplete,
      economicBalance: economicBalanceComplete,
    },
    missing,
  };
}

function calculateCompletionPercentage(stepsProgress: StepsProgress): number {
  const completed = Object.values(stepsProgress).filter(Boolean).length;
  return Math.round((completed / 6) * 100);
}

// ─── Cascade resets ───

type StepName = keyof StepsProgress;

const CASCADE_RESETS: Record<string, StepName[]> = {
  consumption: ['production', 'results', 'economicBalance'],
  surfaces: ['production', 'results', 'economicBalance'],
};

function applyCascadeResets(study: Study, changedField: string): string[] {
  const resetSteps = CASCADE_RESETS[changedField];
  if (!resetSteps) return [];

  const progress = (study.solarStudyProgress as SolarStudyProgress);
  const resets: string[] = [];
  for (const step of resetSteps) {
    if (progress.stepsProgress[step] !== undefined) {
      progress.stepsProgress[step] = undefined;
      resets.push(step);
    }
  }

  // Also clear dependent data for full resets
  if (changedField === 'consumption') {
    // Don't clear surfaces production, only results
    study.results = undefined;
  }
  if (changedField === 'surfaces') {
    study.results = undefined;
  }

  return resets;
}

// ─── File I/O helpers ───

function readStudy(filePath: string): Study {
  if (!existsSync(filePath)) {
    throw new Error(`Study file not found: ${filePath}. Use 'studies init --file ${filePath}' to create one.`);
  }
  const study = JSON.parse(readFileSync(filePath, 'utf-8'));
  assertSolarStudyFile(study, filePath);
  return study;
}

/**
 * `studies set|validate|save` work on a solar study file (`studies init` or `studies pull`). A battery study
 * (or any other JSON) used to fail deep inside with "Cannot set properties of undefined (setting 'stepsProgress')".
 */
function assertSolarStudyFile(study: unknown, filePath: string): asserts study is Study {
  if (!study || typeof study !== 'object' || Array.isArray(study)) {
    throw new Error(`${filePath} is not a study (expected a JSON object from \`studies init\` or \`studies pull\`)`);
  }
  const s = study as Study;
  if (s.studyMode === 'battery' || 'batteryStudyProgress' in s || ('hasSolarInstallation' in s && !('solarStudyProgress' in s))) {
    throw new Error(
      `${filePath} is a battery study, not a solar study: \`studies set …\` does not apply. Use the battery study commands on the ` +
        'saved study: `suntropy battery-studies create|set-client|set-tariff|set-prices|set-curves|set-battery <batteryStudyId>`.',
    );
  }
  if (!s.solarStudyProgress || typeof s.solarStudyProgress !== 'object') {
    throw new Error(
      `${filePath} has no solarStudyProgress, so it is not a solar study file of the CLI: start one with \`studies init --file ${filePath}\` ` +
        'or download a saved one with `studies pull <studyId> --file …`.',
    );
  }
  const progress = s.solarStudyProgress as Partial<SolarStudyProgress>;
  if (!progress.stepsProgress || typeof progress.stepsProgress !== 'object') {
    progress.stepsProgress = { clientDetails: undefined, consumption: undefined, surfacesSelector: undefined, production: undefined, results: undefined, economicBalance: undefined };
  }
}

function writeStudy(filePath: string, study: Study): void {
  writeFileSync(filePath, JSON.stringify(study, null, 2), 'utf-8');
}

/** Read study, apply changes, re-validate, write back, return status */
function updateStudy(
  filePath: string,
  updater: (study: Study) => string | undefined, // returns cascade field name or undefined
): { stepsProgress: StepsProgress; completionPercentage: number; missing: Record<string, string>; cascadeResets: string[] } {
  const study = readStudy(filePath);
  const cascadeField = updater(study);

  // Apply cascade resets
  let cascadeResets: string[] = [];
  if (cascadeField) {
    cascadeResets = applyCascadeResets(study, cascadeField);
  }

  // Re-evaluate all steps
  const { stepsProgress, missing } = evaluateSteps(study);

  // Update solarStudyProgress
  const progress = study.solarStudyProgress as SolarStudyProgress;
  progress.stepsProgress = stepsProgress;
  progress.lastStateUpdateMomentMS = Date.now();
  study.lastStateUpdateMomentMS = Date.now();

  writeStudy(filePath, study);

  return {
    stepsProgress,
    completionPercentage: calculateCompletionPercentage(stepsProgress),
    missing,
    cascadeResets,
  };
}

/**
 * Spreads a total panel count over the study surfaces, keeping the current
 * proportion between them (equal split when none of them has a count yet).
 * Any remainder from the rounding goes to the largest surface.
 *
 * `--panels-count` used to write the whole figure into `surfaces[0]`, which on a
 * multi-surface study silently added panels instead of setting the total: a
 * 24 + 24 roof asked for 48 ended up with 48 + 24 = 72.
 */
function distributePanels(
  surfaces: Record<string, unknown>[],
  total: number,
): number[] {
  if (!surfaces.length) return [];
  if (surfaces.length === 1) return [total];

  const current = surfaces.map((s) => Number(s.panelNumber) || 0);
  const currentTotal = current.reduce((a, b) => a + b, 0);
  const weights = currentTotal > 0
    ? current.map((n) => n / currentTotal)
    : surfaces.map(() => 1 / surfaces.length);

  const counts = weights.map((w) => Math.floor(total * w));
  let remainder = total - counts.reduce((a, b) => a + b, 0);

  // Hand the leftovers out one by one, largest surface first.
  const order = counts
    .map((n, i) => ({ n, i }))
    .sort((a, b) => b.n - a.n)
    .map((x) => x.i);
  for (let k = 0; remainder > 0; k = (k + 1) % order.length) {
    counts[order[k]] += 1;
    remainder -= 1;
  }

  return counts;
}

/** Deep merge: target ← source (non-destructive, arrays replaced not merged) */
function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const key of Object.keys(source)) {
    const sv = source[key];
    const tv = target[key];
    if (sv && typeof sv === 'object' && !Array.isArray(sv) && tv && typeof tv === 'object' && !Array.isArray(tv)) {
      deepMerge(tv as Record<string, unknown>, sv as Record<string, unknown>);
    } else {
      target[key] = sv;
    }
  }
}

// ─── CLI helpers ───

function getGlobalOpts(cmd: Command): OutputOptions & Record<string, unknown> {
  let root = cmd;
  while (root.parent) root = root.parent;
  return root.opts() as any;
}

function resolveFile(opts: { file?: string }): string {
  return opts.file || process.env.SUNTROPY_STUDY || './study.json';
}

type LatLng = { lat: number; lng: number };

/**
 * Resolve the geographic coordinates used to calculate a surface, in order of
 * preference:
 *   1. surface.center          — explicit surface centre (e.g. set by `add surface`)
 *   2. study.location          — study-level location
 *   3. polygonPath centroid    — average of the drawn polygon vertices
 *   4. polygonPath first point — fallback when the centroid is degenerate
 *
 * A surface drawn in the editor arrives with a full `polygonPath` but no
 * `center`, and studies from that flow may also lack `location`. Deriving the
 * coordinate from the polygon lets those surfaces be calculated instead of
 * failing with "no coordinates". Returns null only when no usable point exists.
 */
export function resolveSurfaceCoordinates(
  surface: Record<string, unknown>,
  study: Study,
): LatLng | null {
  const isValid = (c: unknown): c is LatLng => {
    const p = c as LatLng | undefined;
    return !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
  };

  const center = surface.center as LatLng | undefined;
  if (isValid(center)) return { lat: center.lat, lng: center.lng };

  const studyLocation = study.location as LatLng | undefined;
  if (isValid(studyLocation)) return { lat: studyLocation.lat, lng: studyLocation.lng };

  const path = surface.polygonPath as Array<{ lat?: number; lng?: number }> | undefined;
  if (Array.isArray(path) && path.length > 0) {
    const points = path.filter(
      (p): p is LatLng => Number.isFinite(p?.lat) && Number.isFinite(p?.lng),
    );
    if (points.length > 0) {
      // Centroid: average of the polygon vertices.
      const sum = points.reduce(
        (acc, p): LatLng => ({ lat: acc.lat + p.lat, lng: acc.lng + p.lng }),
        { lat: 0, lng: 0 },
      );
      const centroid = { lat: sum.lat / points.length, lng: sum.lng / points.length };
      if (isValid(centroid)) return centroid;
      // Fallback: first valid point of the path.
      return { lat: points[0].lat, lng: points[0].lng };
    }
  }

  return null;
}

/**
 * Installed DC power (Watts) sent to `/solar-study/calculateProduction` for a
 * surface, replicating the frontend `generateCalculateProductionDto`:
 *
 *   installedPower = (panelsLayoutPolygons?.length ?? panelNumber) * panelPeakPower
 *
 * The panel peak power comes from `study.solarPanel.peakPower` — kit mode also
 * populates `solarPanel` from `solarKit.kitSolarPanel`, so both peak-power modes
 * resolve. An explicit `surface.installedPower` (e.g. from `add surface --power`)
 * takes precedence. The old code read only `surface.installedPower || 5000`, a
 * field the frontend never sets, so studies built in the UI were silently
 * calculated for the 5000 W (5 kWp) default.
 *
 * Returns `isDefault: true` when it had to fall back to 5000 W so the caller can
 * warn instead of emitting wrong production numbers silently.
 */
export function resolveSurfaceInstalledPower(
  surface: Record<string, unknown>,
  study: Study,
): { installedPower: number; isDefault: boolean } {
  const explicit = surface.installedPower as number | undefined;
  if (Number.isFinite(explicit) && (explicit as number) > 0) {
    return { installedPower: explicit as number, isDefault: false };
  }

  const solarPanel = study.solarPanel as { peakPower?: number } | undefined;
  const kitPanel = (study.solarKit as { kitSolarPanel?: { peakPower?: number } } | undefined)?.kitSolarPanel;
  const panelPeakPower = (solarPanel?.peakPower as number) || (kitPanel?.peakPower as number) || undefined;

  // Frontend precedence: drawn panel layout length, else surface.panelNumber.
  const layout = surface.panelsLayoutPolygons as unknown[] | undefined;
  const panelCount = layout !== undefined
    ? (layout.length || 0)
    : (surface.panelNumber as number | undefined);

  if (panelPeakPower && Number.isFinite(panelCount) && (panelCount as number) > 0) {
    return { installedPower: (panelCount as number) * panelPeakPower, isDefault: false };
  }

  return { installedPower: 5000, isDefault: true };
}

// ─── Register commands ───

export function registerStudyBuilderCommands(studies: Command): void {

  // ═══════════════════════════════════════════
  //  INIT
  // ═══════════════════════════════════════════
  studies
    .command('init')
    .description(
      'Create a new study workspace (local JSON file with defaults).\n' +
      'Example: suntropy studies init --file /tmp/study.json --name "Residencial 5kW"'
    )
    .option('--file <path>', 'Output file path (default: ./study.json)')
    .option('--name <studyName>', 'Study name')
    .option('--market <code>', 'Market country: es, pt, it, fr, de, etc.', 'es')
    .action(async (opts) => {
      try {
        const filePath = resolveFile(opts);
        const study = createDefaultStudy(opts.name);
        if (opts.market) study.market = opts.market;
        writeStudy(filePath, study);
        const { stepsProgress, missing } = evaluateSteps(study);
        output({
          file: filePath,
          id: study.id,
          name: study.name,
          stepsProgress,
          completionPercentage: 0,
          missing,
        }, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // ═══════════════════════════════════════════
  //  VALIDATE
  // ═══════════════════════════════════════════
  studies
    .command('validate')
    .description(
      'Check completion status of all study steps.\n' +
      'Returns stepsProgress, completionPercentage, and what is missing for each incomplete step.'
    )
    .option('--file <path>', 'Study file path')
    .action(async (opts) => {
      try {
        const study = readStudy(resolveFile(opts));
        const { stepsProgress, missing } = evaluateSteps(study);
        output({
          name: study.name,
          stepsProgress,
          completionPercentage: calculateCompletionPercentage(stepsProgress),
          missing,
        }, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // ═══════════════════════════════════════════
  //  SAVE
  // ═══════════════════════════════════════════
  studies
    .command('save')
    .description(
      'Save study to the backend (POST /solar-study).\n' +
      'If the study has _id, it updates the existing study. Otherwise creates new.\n' +
      'Example: suntropy studies save --file /tmp/study.json --state-id 1'
    )
    .option('--file <path>', 'Study file path')
    .option('--state-id <n>', 'Solar study metadata state ID')
    .option('--credit-amount <n>', 'Credit amount to consume')
    .option('--save-as-new', 'Force save as new study (even if _id exists)')
    .action(async (opts) => {
      try {
        const filePath = resolveFile(opts);
        const global = getGlobalOpts(studies);
        const study = readStudy(filePath);

        // Re-validate before saving
        const { stepsProgress } = evaluateSteps(study);
        const progress = study.solarStudyProgress as SolarStudyProgress;
        progress.stepsProgress = stepsProgress;
        progress.lastStateUpdateMomentMS = Date.now();

        // Auto-add comment like frontend SaveStudyModal
        const isEditing = progress.editingSolarStudy || !!study._id;
        const comments = (study.comments || []) as Record<string, unknown>[];
        const commentType = opts.saveAsNew ? 'duplicated' : (isEditing ? 'modified' : 'created');
        comments.push(createComment(commentType));
        study.comments = comments;

        if (opts.saveAsNew) {
          delete study._id;
        }

        const responseData = (await invoke(STUDIES.save, global, {
          study,
          stateId: opts.stateId,
          creditAmount: opts.creditAmount,
          saveAsNew: Boolean(opts.saveAsNew),
        })) as Record<string, unknown>;

        // If response contains _id or solarStudyId, update local file
        if (responseData?.solarStudyId) {
          study._id = responseData.solarStudyId as string;
          progress.editingSolarStudy = true;
          writeStudy(filePath, study);
        }

        output({
          saved: true,
          metadata: responseData,
          file: filePath,
          completionPercentage: calculateCompletionPercentage(stepsProgress),
        }, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // ═══════════════════════════════════════════
  //  PULL
  // ═══════════════════════════════════════════
  studies
    .command('pull <studyId>')
    .description(
      'Download an existing study from the backend into a local file.\n' +
      'Example: suntropy studies pull abc123 --file /tmp/study.json'
    )
    .option('--file <path>', 'Output file path')
    .action(async (studyId, opts) => {
      try {
        assertStudyObjectId(studyId);
        const filePath = resolveFile(opts);
        const global = getGlobalOpts(studies);
        const study = assertFound(await invoke(STUDIES.get, global, { id: studyId }), 'Solar study', studyId) as Study;

        // Re-validate
        const { stepsProgress, missing } = evaluateSteps(study);
        const progress = (study.solarStudyProgress || {}) as SolarStudyProgress;
        progress.stepsProgress = stepsProgress;
        progress.editingSolarStudy = true;
        study.solarStudyProgress = progress;

        writeStudy(filePath, study);
        output({
          file: filePath,
          _id: study._id,
          name: study.name,
          stepsProgress,
          completionPercentage: calculateCompletionPercentage(stepsProgress),
          missing,
        }, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // ═══════════════════════════════════════════
  //  SET — parent command for all sub-commands
  // ═══════════════════════════════════════════
  const set = studies.command('set').description('Set study properties. Each sub-command auto-validates after changes.');

  // --- set name ---
  set
    .command('name')
    .description('Set the study name')
    .option('--file <path>', 'Study file path')
    .requiredOption('--name <studyName>', 'Study name')
    .action(async (opts) => {
      try {
        const result = updateStudy(resolveFile(opts), (study) => {
          study.name = opts.name;
          return undefined;
        });
        output(result, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // --- set market ---
  set
    .command('market')
    .description('Set the market country code (es, pt, it, fr, de, etc.)')
    .option('--file <path>', 'Study file path')
    .requiredOption('--market <code>', 'Market country code')
    .action(async (opts) => {
      try {
        const result = updateStudy(resolveFile(opts), (study) => {
          study.market = opts.market;
          return undefined;
        });
        output(result, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // --- set client ---
  set
    .command('client')
    .description(
      'Set client details (name, email, phone, cups, address, etc.)\n' +
      'Example: suntropy studies set client --file study.json --name "Juan García" --email j@co.com --cups ES001234'
    )
    .option('--file <path>', 'Study file path')
    .option('--name <clientName>', 'Client name (identifier/razón social)')
    .option('--email <email>', 'Client email')
    .option('--phone <phone>', 'Phone number')
    .option('--cups <cups>', 'CUPS code')
    .option('--address <addr>', 'Address')
    .option('--city <city>', 'City')
    .option('--region <region>', 'Region (comunidad autónoma)')
    .option('--subregion <subregion>', 'Subregion (provincia)')
    .option('--dni <dni>', 'DNI or CIF')
    .option('--sector <sector>', 'Client sector')
    .option('--installation-location <loc>', 'Installation location description')
    .action(async (opts) => {
      try {
        const result = updateStudy(resolveFile(opts), (study) => {
          const cd = (study.clientDetails || {}) as Record<string, unknown>;
          if (opts.name) cd.identifier = opts.name;
          if (opts.email) cd.email = opts.email;
          if (opts.phone) cd.phoneNumber = opts.phone;
          if (opts.cups) cd.cups = opts.cups;
          if (opts.address) cd.address = opts.address;
          if (opts.city) cd.city = opts.city;
          if (opts.region) cd.region = opts.region;
          if (opts.subregion) cd.subregion = opts.subregion;
          if (opts.dni) cd.dniOrCif = opts.dni;
          if (opts.sector) cd.sector = opts.sector;
          if (opts.installationLocation) cd.instalationLocation = opts.installationLocation;
          study.clientDetails = cd;
          return undefined;
        });
        output(result, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // --- set tariff ---
  set
    .command('tariff')
    .description(
      'Set ATR tariff and geographical zone. Auto-sets phase (>3 periods → three_phase).\n' +
      'Common tariff IDs (Spain): 13=2.0TD (3 periods), 14=3.0TD (6 periods)\n' +
      'Zone IDs (Spain): 1=Peninsula, 2=Canarias, 3=Baleares\n' +
      'Example: suntropy studies set tariff --file study.json --tariff-id 13 --zone-id 1'
    )
    .option('--file <path>', 'Study file path')
    .requiredOption('--tariff-id <n>', 'ATR tariff ID')
    .option('--zone-id <n>', 'Geographical zone ID', '1')
    .option('--market <code>', 'Market code for tariff lookup', 'es')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        // Fetch tariff info
        const tariffData: any = await invoke(REFERENCE.tariffs, global, { market: opts.market });
        const tariffs = (Array.isArray(tariffData) ? tariffData : tariffData?.data || []) as Record<string, unknown>[];
        const tariffId = parseInt(opts.tariffId);
        const tariff = tariffs.find((t) => t.idTarifaATR === tariffId);
        if (!tariff) {
          outputError(new Error(`Tariff ID ${tariffId} not found. Available: ${tariffs.map((t) => `${t.idTarifaATR}=${t.nombre}`).join(', ')}`));
          return;
        }

        // Fetch zone info
        const zoneData: any = await invoke(REFERENCE.zones, global, { market: opts.market });
        const zones = (Array.isArray(zoneData) ? zoneData : zoneData?.data || []) as Record<string, unknown>[];
        const zoneId = parseInt(opts.zoneId);
        const zone = zones.find((z) => z.idZona === zoneId);

        const result = updateStudy(resolveFile(opts), (study) => {
          study.atrTariff = tariff;
          if (zone) study.geographicalZone = zone;

          // Auto-set phase based on tariff periods (replicates frontend logic)
          const periods = (tariff.periods as number) || 3;
          study.instalationPhaseNumber = periods > 3 ? 'three_phase' : 'single_phase';

          return undefined; // no cascade reset for tariff change
        });

        output(result, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // --- set prices ---
  set
    .command('prices')
    .description(
      'Set energy prices by period.\n' +
      'Examples:\n' +
      '  suntropy studies set prices --file study.json --energy \'{"p1":0.15,"p2":0.08,"p3":0.06}\'\n' +
      '  suntropy studies set prices --file study.json --energy-p1 0.15 --energy-p2 0.08 --energy-p3 0.06\n' +
      '  suntropy studies set prices --file study.json --energy \'{"p1":0.15,...}\' --power \'{"p1":40,...}\' --contracted \'{"p1":5.5,...}\''
    )
    .option('--file <path>', 'Study file path')
    .option('--energy <json>', 'Energy prices JSON: {"p1":N,"p2":N,...}')
    .option('--energy-p1 <n>', 'Energy price period 1 (€/kWh)')
    .option('--energy-p2 <n>', 'Energy price period 2 (€/kWh)')
    .option('--energy-p3 <n>', 'Energy price period 3 (€/kWh)')
    .option('--energy-p4 <n>', 'Energy price period 4 (€/kWh)')
    .option('--energy-p5 <n>', 'Energy price period 5 (€/kWh)')
    .option('--energy-p6 <n>', 'Energy price period 6 (€/kWh)')
    .option('--power <json>', 'Power prices JSON: {"p1":N,"p2":N,...} (€/kW·day)')
    .option('--contracted <json>', 'Contracted power JSON: {"p1":N,"p2":N,...} (kW)')
    .option('--extra-cost-p1 <n>', 'Extra cost price P1 (Portugal market)')
    .action(async (opts) => {
      try {
        const result = updateStudy(resolveFile(opts), (study) => {
          // Energy prices: from JSON or individual flags
          const ep = (study.energyPrices || { units: '€/kWh' }) as Record<string, unknown>;
          if (opts.energy) {
            const parsed = JSON.parse(opts.energy);
            Object.assign(ep, parsed);
          }
          for (let i = 1; i <= 6; i++) {
            const val = opts[`energyP${i}`];
            if (val !== undefined) ep[`p${i}`] = parseFloat(val);
          }
          study.energyPrices = ep;

          // Power prices
          if (opts.power) {
            const pp = (study.powerPrices || { units: '€/kW · dia' }) as Record<string, unknown>;
            Object.assign(pp, JSON.parse(opts.power));
            study.powerPrices = pp;
          }

          // Contracted power
          if (opts.contracted) {
            const cp = (study.contractedPower || {}) as Record<string, unknown>;
            Object.assign(cp, JSON.parse(opts.contracted));
            study.contractedPower = cp;
          }

          // Extra cost (Portugal)
          if (opts.extraCostP1 !== undefined) {
            study.extraCostPrice = { p1: parseFloat(opts.extraCostP1), units: '€/kWh' };
          }

          return undefined; // no cascade
        });
        output(result, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // --- set consumption ---
  set
    .command('consumption')
    .description(
      'Set the consumption curve.\n' +
      'Modes:\n' +
      '  --from-file <path>     Load PowerCurve from JSON file\n' +
      '  --annual + --pattern   Generate via consumption-estimation API\n' +
      '  --by-period <json>     Period consumption: {"p1":N,"p2":N,"p3":N} + REE profile\n' +
      '  --monthly <json>       Monthly consumption: {"1":N,"2":N,...,"12":N} + REE profile\n' +
      '  --monthly-by-period    Monthly by period: {"1":{"p1":N,"p2":N},...} + REE profile\n\n' +
      'Examples:\n' +
      '  suntropy studies set consumption --file study.json --from-file /tmp/cons.json\n' +
      '  suntropy studies set consumption --file study.json --annual 4000 --pattern Balance\n' +
      '  suntropy studies set consumption --file study.json --by-period \'{"p1":2500,"p2":1000,"p3":500}\'\n' +
      '  suntropy studies set consumption --file study.json --monthly \'{"1":350,"2":320,...}\''
    )
    .option('--file <path>', 'Study file path')
    .option('--from-file <curvePath>', 'Load PowerCurve from JSON file')
    .option('--annual <kWh>', 'Annual consumption in kWh')
    .option('--pattern <name>', 'Pattern: Balance, Nightly, Morning, Afternoon, Domestic, Commercial')
    .option('--by-period <json>', 'Period consumption JSON: {"p1":N,"p2":N,...}')
    .option('--monthly <json>', 'Monthly consumption JSON: {"1":N,...,"12":N}')
    .option('--monthly-by-period <json>', 'Monthly by period: {"1":{"p1":N,...},...}')
    .option('--tariff <code>', 'Tariff code for profile lookup (default: from study)')
    .option('--market <code>', 'Market code (default: from study)')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        const filePath = resolveFile(opts);
        const study = readStudy(filePath);
        const studyTariff = (study.atrTariff as Record<string, unknown>)?.nombre as string || '3.0TD';
        const studyMarket = (study.market as string) || 'es';
        const tariff = opts.tariff || studyTariff;
        const market = opts.market || studyMarket;
        const year = new Date().getFullYear();

        let curveData: unknown;
        let introductionMode: string;

        if (opts.fromFile) {
          // Load from file
          curveData = JSON.parse(readFileSync(opts.fromFile, 'utf-8'));
          introductionMode = 'upload';

        } else if (opts.annual && opts.pattern) {
          // Generate via backend /consumption-estimation
          curveData = await invoke(REFERENCE.estimate, global, {
            startDate: `${year}-01-01`,
            endDate: `${year}-12-31`,
            tariff,
            type: 'Final',
            annualConsumption: opts.annual,
            market,
            consumptionType: opts.pattern,
          });
          introductionMode = 'consumption_patterns';

        } else if (opts.byPeriod) {
          // Fetch REE profile + period distribution, apply locally
          const periodValues = JSON.parse(opts.byPeriod);
          curveData = await generateFromProfile(global, tariff, market, year, 'CONSUMPTION_BY_PERIOD', periodValues);
          introductionMode = 'periods';

        } else if (opts.monthly) {
          // Fetch REE profile, apply monthly consumption
          const monthValues = JSON.parse(opts.monthly);
          curveData = await generateFromProfile(global, tariff, market, year, 'MONTH_CONSUMPTION', monthValues);
          introductionMode = 'monthly_consumption';

        } else if (opts.monthlyByPeriod) {
          // Complex: monthly by period
          const monthPeriodValues = JSON.parse(opts.monthlyByPeriod);
          curveData = await generateFromProfile(global, tariff, market, year, 'MONTHLY_BY_PERIOD', monthPeriodValues);
          introductionMode = 'monthly_periods';

        } else {
          outputError(new Error('Specify one of: --from-file, --annual + --pattern, --by-period, --monthly, --monthly-by-period'));
          return;
        }

        // Update study with consumption
        const result = updateStudy(filePath, (s) => {
          s.consumption = curveData;
          s.consumptionIntroductionMode = introductionMode;
          if (opts.annual) s.monthlyConsumption = parseFloat(opts.annual) / 12;
          if (opts.pattern) s.selectedConsumptionPattern = opts.pattern;
          if (opts.byPeriod) s.periodConsumptionDictionary = JSON.parse(opts.byPeriod);
          if (opts.monthly) s.monthConsumptionDictionary = JSON.parse(opts.monthly);
          if (opts.monthlyByPeriod) s.monthPeriodConsumptionDictionary = JSON.parse(opts.monthlyByPeriod);
          return 'consumption'; // trigger cascade
        });

        output(result, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // --- add surface ---
  studies
    .command('add')
    .description('Add elements to the study')
    .command('surface')
    .description(
      'Add a solar surface to the study.\n' +
      'Example: suntropy studies add surface --file study.json --lat 37.39 --lon -5.99 --angle 30 --azimuth 180 --power 5000'
    )
    .option('--file <path>', 'Study file path')
    .requiredOption('--lat <n>', 'Latitude')
    .requiredOption('--lon <n>', 'Longitude')
    .option('--angle <n>', 'Panel inclination degrees', '30')
    .option('--azimuth <n>', 'Panel azimuth degrees (0=N, 180=S)', '180')
    .option('--power <w>', 'Installed power in Watts')
    .option('--panels-count <n>', 'Number of panels')
    .option('--production <file>', 'Production PowerCurve JSON file to attach')
    .option('--identifier <name>', 'Surface name/identifier')
    .action(async (opts) => {
      try {
        const result = updateStudy(resolveFile(opts), (study) => {
          const lat = parseFloat(opts.lat);
          const lng = parseFloat(opts.lon);
          const surface: Record<string, unknown> = {
            surfaceId: v4(),
            name: opts.identifier || `Surface ${((study.surfaces as unknown[])?.length || 0) + 1}`,
            inclination: parseFloat(opts.angle),
            orientation: parseFloat(opts.azimuth),
            panelInclination: parseFloat(opts.angle),
            panelOrientation: parseFloat(opts.azimuth),
            lossesPercentage: 14,
            // polygonPath required by backend metadata constructor
            polygonPath: [{ lat, lng }],
          };
          if (opts.power) surface.installedPower = parseFloat(opts.power);
          if (opts.panelsCount) surface.panelNumber = parseInt(opts.panelsCount);
          if (opts.production) {
            surface.production = JSON.parse(readFileSync(opts.production, 'utf-8'));
          }

          // Also set study-level location
          study.location = { lat: parseFloat(opts.lat), lng: parseFloat(opts.lon) };
          study.mapCenter = { lat: parseFloat(opts.lat), lng: parseFloat(opts.lon) };

          const surfaces = (study.surfaces as unknown[]) || [];
          surfaces.push(surface);
          study.surfaces = surfaces;

          return 'surfaces'; // cascade
        });
        output(result, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // --- remove surface ---
  studies
    .command('remove')
    .description('Remove elements from the study')
    .command('surface')
    .description('Remove a surface by index')
    .option('--file <path>', 'Study file path')
    .requiredOption('--index <n>', 'Surface index (0-based)')
    .action(async (opts) => {
      try {
        const result = updateStudy(resolveFile(opts), (study) => {
          const surfaces = (study.surfaces as unknown[]) || [];
          const idx = parseInt(opts.index);
          if (idx < 0 || idx >= surfaces.length) {
            throw new Error(`Surface index ${idx} out of range (0-${surfaces.length - 1})`);
          }
          surfaces.splice(idx, 1);
          study.surfaces = surfaces.length > 0 ? surfaces : undefined;
          return 'surfaces'; // cascade
        });
        output(result, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // --- set panel ---
  set
    .command('panel')
    .description(
      'Set solar panel for the study. Auto-sets peakPowerIntroductionMode to "solarPanel".\n' +
      'Fetches full panel data from inventory.\n' +
      '--panels-count is the TOTAL for the study: it is spread over the surfaces keeping\n' +
      'their current proportion (use --surface-index to target a single surface).\n' +
      'The response lists the resulting panelNumber per surface.\n' +
      'Example: suntropy studies set panel --file study.json --panel-id 456 --panels-count 12'
    )
    .option('--file <path>', 'Study file path')
    .requiredOption('--panel-id <n>', 'Solar panel ID from inventory')
    .option('--panels-count <n>', 'TOTAL number of panels of the study, spread over its surfaces keeping their current proportion')
    .option('--surface-index <n>', 'Apply --panels-count to this surface only (0-based) instead of spreading it')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        // Fetch full panel data
        const panel = await invoke(inventoryOps(resourceByName('panels')).get, global, { id: String(opts.panelId) });

        let distribution: { surfaceIndex: number; panelNumber: number }[] = [];
        const result = updateStudy(resolveFile(opts), (study) => {
          study.solarPanel = panel;
          study.peakPowerIntroductionMode = 'solarPanel';
          // Clear kit when switching to panel mode
          study.solarKit = undefined;
          if (opts.panelsCount) {
            const surfaces = study.surfaces as Record<string, unknown>[] | undefined;
            const total = parseInt(opts.panelsCount);
            if (surfaces?.length) {
              if (opts.surfaceIndex !== undefined) {
                const idx = parseInt(opts.surfaceIndex);
                if (!Number.isInteger(idx) || idx < 0 || idx >= surfaces.length) {
                  throw new Error(
                    `--surface-index ${opts.surfaceIndex} is out of range: the study has ${surfaces.length} surface(s)`
                  );
                }
                surfaces[idx].panelNumber = total;
              } else {
                const counts = distributePanels(surfaces, total);
                surfaces.forEach((surface, i) => { surface.panelNumber = counts[i]; });
              }
              distribution = surfaces.map((surface, i) => ({
                surfaceIndex: i,
                panelNumber: Number(surface.panelNumber) || 0,
              }));
            }
          }
          return undefined;
        });
        // Report what each surface ended up with: a caller that assumes the
        // total landed where it asked would otherwise misreport the peak power.
        output(distribution.length ? { ...result, surfaces: distribution } : result, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // --- set kit ---
  set
    .command('kit')
    .description(
      'Set solar kit for the study. Auto-sets peakPowerIntroductionMode to "solarKit".\n' +
      'Fetches full kit data from inventory.\n' +
      'Example: suntropy studies set kit --file study.json --kit-id 123'
    )
    .option('--file <path>', 'Study file path')
    .requiredOption('--kit-id <n>', 'Solar kit ID from inventory')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        // v1 has no GET /:id for kits (list + lookup); v2 does (B-69).
        const kit = await invoke(inventoryOps(resourceByName('kits')).get, global, { id: String(parseInt(opts.kitId)) });

        const result = updateStudy(resolveFile(opts), (study) => {
          study.solarKit = kit;
          study.peakPowerIntroductionMode = 'solarKit';
          // Clear panel + inverters when switching to kit mode
          study.solarPanel = undefined;
          study.solarInverters = undefined;
          return undefined;
        });
        output(result, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // --- set inverter ---
  set
    .command('inverter')
    .description(
      'Set inverter(s) for the study (when using solarPanel mode).\n' +
      'REPLACES the whole list: pass every inverter of the installation, comma-separated,\n' +
      'repeating an id as many times as units there are. The response reports how many\n' +
      'were there before and how many are there now.\n' +
      'Example: suntropy studies set inverter --file study.json --inverter-id 789,789'
    )
    .option('--file <path>', 'Study file path')
    .requiredOption('--inverter-id <ids>', 'Inverter ID(s), comma-separated for multiple')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        const ids = opts.inverterId.split(',').map((s: string) => parseInt(s.trim()));
        const getInverter = inventoryOps(resourceByName('inverters')).get;

        const inverters: unknown[] = [];
        for (const id of ids) {
          inverters.push(await invoke(getInverter, global, { id: String(id) }));
        }

        let previousCount = 0;
        const result = updateStudy(resolveFile(opts), (study) => {
          previousCount = (study.solarInverters as unknown[] | undefined)?.length ?? 0;
          study.solarInverters = inverters;
          return undefined;
        });
        // The list is replaced, not appended: say so, because dropping units
        // silently undersizes the installation and its budget.
        output({ ...result, inverters: { before: previousCount, after: inverters.length } }, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // --- set phase ---
  set
    .command('phase')
    .description('Manually set installation phase (overrides auto-set from tariff)')
    .option('--file <path>', 'Study file path')
    .requiredOption('--phase <type>', 'Phase: single_phase or three_phase')
    .action(async (opts) => {
      try {
        if (!['single_phase', 'three_phase'].includes(opts.phase)) {
          outputError(new Error('Phase must be single_phase or three_phase'));
          return;
        }
        const result = updateStudy(resolveFile(opts), (study) => {
          study.instalationPhaseNumber = opts.phase;
          return undefined;
        });
        output(result, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // --- set economics ---
  set
    .command('economics')
    .description(
      'Set economic parameters for the study.\n' +
      'Example: suntropy studies set economics --file study.json --margin 15 --total-cost 6500 --lifetime 25'
    )
    .option('--file <path>', 'Study file path')
    .option('--margin <n>', 'Margin percentage')
    .option('--total-cost <n>', 'Total installation cost (€)')
    .option('--lifetime <n>', 'Installation lifetime in years')
    .option('--inflation <n>', 'Inflation rate percentage')
    .option('--taxes-pct <n>', 'Tax percentage')
    .option('--include-taxes', 'Include taxes in pricing')
    .option('--commercial-fee <n>', 'Commercial fee percentage')
    .option('--excesses-mode <mode>', 'Excesses compensation: gridSelling, PPA, noInjection, virtualBattery')
    .option('--excesses-buy-price <n>', 'Excesses buy price (€/MWh)')
    .option('--excesses-selling-price <n>', 'Excesses selling price (€/MWh)')
    .option('--peak-power-cost <n>', 'Cost per Wp (€/Wp). If --total-cost is omitted, totalCost is derived as cost × installed peak power (W)')
    .option('--guarantee-production <n>', 'Guarantee production percentage')
    .action(async (opts) => {
      try {
        const result = updateStudy(resolveFile(opts), (study) => {
          const er = (study.economicResults || {}) as Record<string, unknown>;
          if (opts.margin !== undefined) er.margen = parseFloat(opts.margin);
          if (opts.totalCost !== undefined) er.totalCost = parseFloat(opts.totalCost);
          if (opts.lifetime !== undefined) er.instalationLifeTime = parseInt(opts.lifetime);
          if (opts.inflation !== undefined) er.inflation = parseFloat(opts.inflation);
          if (opts.taxesPct !== undefined) er.taxesPercentage = parseFloat(opts.taxesPct);
          if (opts.includeTaxes) er.includeTaxes = true;
          if (opts.commercialFee !== undefined) er.commercialFeePercentage = parseFloat(opts.commercialFee);
          if (opts.excessesMode) er.excessesCompensationMode = opts.excessesMode;
          if (opts.excessesBuyPrice !== undefined) er.excessesBuyPrice = parseFloat(opts.excessesBuyPrice);
          if (opts.excessesSellingPrice !== undefined) er.excessesSellingPrice = parseFloat(opts.excessesSellingPrice);
          if (opts.peakPowerCost !== undefined) er.peakPowerCost = parseFloat(opts.peakPowerCost);
          if (opts.guaranteeProduction !== undefined) er.guaranteeProductionPercentage = parseFloat(opts.guaranteeProduction);

          // Auto-derive totalCost from the per-Wp cost when --peak-power-cost is set
          // but --total-cost is not. The economic balance uses economicResults.totalCost
          // as the source of truth; the frontend only derives the €/Wp figure from it
          // (totalCost / installedPeakPowerWp). We invert that here so setting the €/Wp
          // cost alone yields a correct total instead of leaving totalCost untouched
          // (which previously kept the balance at 0). Installed peak power is the sum of
          // the surfaces' resolved installedPower (W); peakPowerCost is €/Wp, so
          // totalCost = cost × watts. If no surface has a resolvable power we warn
          // (non-fatal) instead of writing a wrong total.
          if (opts.peakPowerCost !== undefined && opts.totalCost === undefined) {
            const surfaces = (study.surfaces as Record<string, unknown>[] | undefined) || [];
            let totalWatts = 0;
            let resolvedCount = 0;
            let anyDefault = false;
            for (const surface of surfaces) {
              const { installedPower, isDefault } = resolveSurfaceInstalledPower(surface, study);
              if (isDefault) {
                anyDefault = true;
                continue;
              }
              totalWatts += installedPower;
              resolvedCount += 1;
            }
            if (resolvedCount > 0 && !anyDefault) {
              er.totalCost = Math.round(parseFloat(opts.peakPowerCost) * totalWatts * 100) / 100;
            } else {
              process.stderr.write(
                JSON.stringify({
                  warning:
                    'Set --peak-power-cost but could not derive totalCost: ' +
                    (surfaces.length === 0
                      ? 'the study has no surfaces.'
                      : 'some surfaces have no resolvable installed power (set panels + kit/panel first).') +
                    ' Pass --total-cost explicitly to set it.',
                }) + '\n',
              );
            }
          }

          study.economicResults = er;
          return undefined;
        });
        output(result, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // --- set custom-assets ---
  set
    .command('custom-assets')
    .description(
      'Set selected custom assets for the study.\n' +
      'Example: suntropy studies set custom-assets --file study.json --asset 100:12 --asset 200:1'
    )
    .option('--file <path>', 'Study file path')
    .requiredOption('--asset <id:qty>', 'Custom asset as id:quantity (repeatable)', collectAssets, [])
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        // Fetch full custom asset data for each
        const getAsset = inventoryOps(resourceByName('custom-assets')).get;
        const assets: unknown[] = [];
        for (const { id, quantity } of opts.asset) {
          assets.push({ customAsset: await invoke(getAsset, global, { id: String(id) }), quantity });
        }

        const result = updateStudy(resolveFile(opts), (study) => {
          study.selectedCustomAssets = assets;
          return undefined;
        });
        output(result, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // --- set batteries ---
  // The battery integrated in the solar study, in the model the app reads:
  // activeBatteries + batteriesConfiguration {batteries (the inventory battery),
  // capacity, includedModules, cost, strategy, options}. It used to write
  // batteryId/batteriesNumber, which the app ignores.
  addBatteryConfigOptions(
    set
      .command('batteries')
      .summary('Battery integrated in the solar study (local file; results via `studies batteries set`)')
      .description(
        'Put the battery integrated in the solar study (local file): the inventory battery, its capacity or modules, cost, ' +
        'management strategy and options, as the app keeps them. The results with battery are NOT calculated locally: ' +
        'after `studies save`, run `studies batteries set <studyId>` (or open the study in the app) to calculate them.\n' +
        'Example: suntropy studies set batteries --file study.json --battery-id 789 --strategy timeOfUse --cost 4500\n' +
        '         suntropy studies set batteries --file study.json --disable'
      )
      .option('--file <path>', 'Study file path')
      .option('--enable', 'Turn the battery on (default when --battery-id is given)')
      .option('--disable', 'Turn the battery off (keeps its configuration)')
      .addOption(new Option('--count <n>', 'Removed: use --capacity or --modules').hideHelp()),
  ).action(async (opts) => {
      try {
        if (opts.count !== undefined) {
          throw new Error('--count is gone (the app never read it): give --capacity <kWh> or --modules <kWh>:<quantity> for modular batteries');
        }
        if (opts.enable && opts.disable) throw new Error('--enable and --disable go apart');
        const global = getGlobalOpts(studies);
        const filePath = resolveFile(opts);
        const configures = ['batteryId', 'capacity', 'modules', 'cost', 'strategy', 'solarForecast', 'allowGridCharging',
          'dischargeInMidPeriods', 'backupReserve', 'peakShavingMargin', 'minContractedPower'].some((k) => opts[k] !== undefined);
        if (!configures && !opts.enable && !opts.disable) {
          throw new Error('give --battery-id (and the rest of the configuration), --enable or --disable');
        }
        if (opts.capacity !== undefined && opts.modules) throw new Error('--capacity and --modules go apart (the modules give the capacity)');
        // Read the inventory before touching the file.
        const battery = opts.batteryId !== undefined ? await inventoryBattery(global as any, opts.batteryId) : undefined;
        let config: Record<string, any> | undefined;
        const result = updateStudy(filePath, (study) => {
          if (configures) {
            config = batteriesConfigurationOf(study.batteriesConfiguration as Record<string, any> | undefined, battery, opts);
            study.batteriesConfiguration = config;
          }
          if (opts.disable) study.activeBatteries = false;
          else if (opts.enable || battery) study.activeBatteries = true;
          if (opts.enable && !(study.batteriesConfiguration as Record<string, any> | undefined)?.batteries) {
            throw new Error('the study has no battery yet: give --battery-id');
          }
          config = study.batteriesConfiguration as Record<string, any>;
          return undefined;
        });
        const study = readStudy(filePath);
        output({
          ...result,
          activeBatteries: Boolean(study.activeBatteries),
          battery: config?.batteries
            ? {
                batteryId: config.batteries.batteryId,
                name: config.batteries.name,
                capacityKwh: config.capacity ?? null,
                modules: config.includedModules?.length ? config.includedModules : undefined,
                strategy: config.strategy ?? null,
                cost: config.cost?.value ?? null,
              }
            : null,
          note:
            'Results with the battery are not calculated in the local file. Save the study (`studies save`) and run ' +
            '`studies batteries set <studyId>` (same flags) to calculate them, or open it in the app.',
        }, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // --- set data (generic fallback) ---
  set
    .command('data')
    .description(
      'Generic JSON merge into the study (fallback for any field).\n' +
      'Example: suntropy studies set data --file study.json --data \'{"referenceId":"REF-001"}\''
    )
    .option('--file <path>', 'Study file path')
    .requiredOption('--data <json>', 'JSON to merge into the study')
    .action(async (opts) => {
      try {
        const parsed = JSON.parse(opts.data);
        // Detect cascade fields
        const cascadeFields = Object.keys(parsed);
        let cascadeField: string | undefined;
        if (cascadeFields.includes('consumption')) cascadeField = 'consumption';
        if (cascadeFields.includes('surfaces')) cascadeField = 'surfaces';

        const result = updateStudy(resolveFile(opts), (study) => {
          deepMerge(study, parsed);
          return cascadeField;
        });
        output(result, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // ═══════════════════════════════════════════
  //  CALCULATE — commands that call backend APIs
  // ═══════════════════════════════════════════

  // --- calculate production ---
  studies
    .command('calculate')
    .description('Calculate derived data for the study')
    .command('production')
    .description(
      'Calculate production for study surfaces using backend API.\n' +
      'The curve gets the year and the exact dates of the study consumption (the year before\n' +
      'the current one when there is no consumption yet), as the app does.\n' +
      'Example: suntropy studies calculate production --file study.json [--surface-index 0 | --all-surfaces]'
    )
    .option('--file <path>', 'Study file path')
    .option('--surface-index <n>', 'Calculate for specific surface index')
    .option('--all-surfaces', 'Calculate for all surfaces')
    .option('--losses <n>', 'Losses percentage', '14')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        const filePath = resolveFile(opts);
        const study = readStudy(filePath);
        const surfaces = study.surfaces as Record<string, unknown>[] | undefined;

        if (!surfaces?.length) {
          outputError(new Error('No surfaces in study. Use: studies add surface'));
          return;
        }

        // Production for the year and range of the consumption, or last year without one (frontend parity).
        const consumption = study.consumption as { days?: unknown[] } | undefined;
        const dates = productionRequestDates(consumption);
        const market = study.market as string | undefined;

        const indicesToCalc = opts.surfaceIndex !== undefined
          ? [parseInt(opts.surfaceIndex)]
          : Array.from({ length: surfaces.length }, (_, i) => i);

        for (const idx of indicesToCalc) {
          const surface = surfaces[idx];
          if (!surface) continue;
          // Coordinates: surface center → study location → drawn polygon (centroid, else first point)
          const coords = resolveSurfaceCoordinates(surface, study);
          if (!coords) {
            outputError(new Error(`Surface ${idx} has no coordinates. Use: studies add surface --lat N --lon N`));
            continue;
          }
          const { lat, lng } = coords;
          // Installed power: explicit → (panel layout | panelNumber) × panel peak power (frontend parity)
          const { installedPower, isDefault } = resolveSurfaceInstalledPower(surface, study);
          if (isDefault) {
            outputError(new Error(
              `Surface ${idx} has no resolvable installed power (no installedPower, and no panel layout / panelNumber with a solarPanel/solarKit peak power). `
              + `Using the 5000W default — production will be wrong. Set the panels and kit/panel before calculating.`,
            ));
          }
          const body: Record<string, unknown> = {
            lat,
            long: lng,
            instaledPower: installedPower,
            angle: (surface.inclination as number) || (surface.angle as number) || 30,
            azimuth: (surface.orientation as number) || (surface.azimuth as number) || 180,
            lossesPercentage: parseFloat(opts.losses),
            ...dates,
            isOptimized: false,
          };
          if (market) body.market = market;
          const production = await invoke(STUDIES.calculateProduction, global, body) as Record<string, unknown> | null;
          // Same dates as the consumption: results cross both curves by exact date (frontend alignPowerCurveDates).
          if (production && Array.isArray(production.days) && consumption?.days?.length) {
            production.days = alignProductionToConsumption(production.days, consumption);
          }
          surface.production = production;
        }

        // Write back and validate
        const result = updateStudy(filePath, (s) => {
          s.surfaces = surfaces;
          return undefined; // don't cascade — we're setting production, not changing surfaces
        });
        output(result, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // --- calculate results ---
  studies
    .command('calculate-results')
    .description(
      'Calculate energy results replicating frontend SolarResultCalculator.\n' +
      'Computes: net consumption, excesses, spending/savings by period, coverage.\n' +
      'Requires: consumption, production, energyPrices, atrTariff.\n' +
      'Example: suntropy studies calculate-results --file study.json'
    )
    .option('--file <path>', 'Study file path')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        const filePath = resolveFile(opts);
        const study = readStudy(filePath);

        const consumption = study.consumption as { days?: unknown[]; identifier?: string } | undefined;
        if (!consumption?.days?.length) {
          outputError(new Error('No consumption curve. Use: studies set consumption'));
          return;
        }

        const surfaces = study.surfaces as Record<string, unknown>[] | undefined;
        if (!surfaces?.length) {
          outputError(new Error('No surfaces. Use: studies add surface'));
          return;
        }

        const energyPrices = study.energyPrices as ByPeriodValues | undefined;
        if (!energyPrices) {
          outputError(new Error('No energy prices. Use: studies set prices'));
          return;
        }

        const { PowerCurve } = await import('energy-types/lib/energy/classes/powerCurve.class.js');

        // Build consumption PowerCurve
        const consCurve = new PowerCurve(consumption.days, false, consumption.identifier || 'consumption', false);

        // Aggregate production from all surfaces (replicates SolarResultCalculator.aggregateProductionResults)
        let totalProdCurve: InstanceType<typeof PowerCurve> | null = null;
        const dateWarnings: string[] = [];
        for (const [surfIndex, surf] of surfaces.entries()) {
          const prod = surf.production as { days?: unknown[]; identifier?: string } | undefined;
          if (prod?.days?.length) {
            const warning = dateMismatchWarning(consumption, prod, `Production of surface ${surfIndex}`);
            if (warning) dateWarnings.push(warning);
            const surfProd = new PowerCurve(prod.days, false, prod.identifier || 'production', false);
            totalProdCurve = totalProdCurve ? totalProdCurve.aggregatePowerCurve(surfProd) : surfProd;
          }
        }

        if (!totalProdCurve) {
          outputError(new Error('No production curves found. Use: studies calculate production'));
          return;
        }
        for (const warning of dateWarnings) process.stderr.write(JSON.stringify({ warning }) + '\n');

        const results: Record<string, unknown> = {};

        // --- Core energy calculations (always computed) ---

        // Net consumption = consumption - production
        const netConsumptionCurve = consCurve.aggregatePowerCurve(totalProdCurve.applyMultiplier(-1));
        results.netConsumption = netConsumptionCurve;

        // Total production
        results.totalProduction = totalProdCurve.getTotalAcumulate();

        // Consumption coverage percentage
        results.totalConsumptionCoverage =
          ((results.totalProduction as number) / consCurve.getTotalAcumulate()) * 100;

        // --- Period-based economic calculations (replicates SolarResultCalculator.calculateResults) ---
        const periodDistribution = await fetchPeriodDistribution(study, global);

        if (periodDistribution) {
          const clientDetails = study.clientDetails as Record<string, unknown> | undefined;
          const market = study.market as string | undefined;
          const oneBaseEnergyDiscountFactor = 1 - ((study.energyPricesDiscount as number) || 0) / 100;
          const oneBasePowerDiscountFactor = 1 - ((study.powerPricesDiscount as number) || 0) / 100;

          // Positive net consumption (filter out negatives = energy still needed from grid)
          const positiveNetConsumptionCurve = netConsumptionCurve.filterNegativeValues();
          const positiveNetByPeriod = positiveNetConsumptionCurve.aggregateByPeriod(periodDistribution);
          const rawConsumptionByPeriod = consCurve.aggregateByPeriod(periodDistribution);

          // Contracted power costs (if useAlternativePrices)
          const contractedPower = (study.contractedPower || {}) as ByPeriodValues;
          const powerPrices = (study.powerPrices || {}) as ByPeriodValues;
          const contractedPowerRawCostByPeriod: ByPeriodValues = {};
          if (study.useAlternativePrices) {
            for (let i = 1; i <= 6; i++) {
              const p = `p${i}`;
              if (contractedPower[p] && powerPrices[p]) {
                contractedPowerRawCostByPeriod[p] =
                  (contractedPower[p] as number) * 365 * (powerPrices[p] as number) * oneBasePowerDiscountFactor;
              }
            }
          }

          // PT market peak cost
          if (market === 'pt') {
            const extraCostPrice = (study.extraCostPrice || {}) as ByPeriodValues;
            let numberOfP1hours = 0;
            periodDistribution.forEach((day: any) => {
              Object.values(day.valuesList).forEach((hour: any) => {
                if (hour === 1) numberOfP1hours++;
              });
            });
            const coefficient =
              (1 / numberOfP1hours) * ((extraCostPrice.p1 as number) || 0) * netConsumptionCurve.days.length;
            results.rawPeakConsumptionCostPt = ((rawConsumptionByPeriod as any)?.p1 || 0) * coefficient;
            results.netPeakConsumptionCostPt = ((positiveNetByPeriod as any)?.p1 || 0) * coefficient;
          }

          // Raw spending by period
          const totalRawSpendingByPeriod: ByPeriodValues = {};
          for (let i = 1; i <= 6; i++) {
            const p = `p${i}`;
            const rawConsP = (rawConsumptionByPeriod as any)?.[p] || 0;
            const priceP = (energyPrices[p] as number) || 0;
            const includeTaxes = clientDetails?.includeTaxes;
            const taxPct = (clientDetails?.taxesPercentage as number) || 0;
            const priceWithTax = includeTaxes && taxPct ? priceP * (1 + taxPct / 100) : priceP;
            totalRawSpendingByPeriod[p] =
              rawConsP * priceWithTax * oneBaseEnergyDiscountFactor +
              ((contractedPowerRawCostByPeriod[p] as number) || 0);
          }
          results.totalRawSpendingByPeriod = totalRawSpendingByPeriod;

          // Total raw spending
          results.totalRawSpending =
            Object.values(totalRawSpendingByPeriod)
              .filter((v): v is number => typeof v === 'number')
              .reduce((a, b) => a + b, 0) + ((results.rawPeakConsumptionCostPt as number) || 0);

          // Net spending by period + alternative prices
          const alternativeEnergyPrices = (study.alternativeEnergyPrices || {}) as ByPeriodValues;
          const alternativePowerPrices = (study.alternativePowerPrices || {}) as ByPeriodValues;
          const contractedPowerFinalCostByPeriod: ByPeriodValues = {};
          const contractedPowerSavingsByPeriod: ByPeriodValues = {};

          if (study.useAlternativePrices) {
            for (let i = 1; i <= 6; i++) {
              const p = `p${i}`;
              if (contractedPower[p] && alternativePowerPrices[p]) {
                contractedPowerFinalCostByPeriod[p] =
                  (contractedPower[p] as number) * 365 * (alternativePowerPrices[p] as number);
              }
              if (contractedPower[p] && powerPrices[p] && alternativePowerPrices[p]) {
                contractedPowerSavingsByPeriod[p] =
                  (contractedPower[p] as number) * 365 * (powerPrices[p] as number) * oneBasePowerDiscountFactor -
                  (contractedPower[p] as number) * 365 * (alternativePowerPrices[p] as number) * oneBasePowerDiscountFactor;
              }
            }
            results.contractedPowerSavingsByPeriod = contractedPowerSavingsByPeriod;
          }

          const totalNetSpendingByPeriod: ByPeriodValues = {};
          const alternativeTotalNetSpendingByPeriod: ByPeriodValues = {};

          for (let i = 1; i <= 6; i++) {
            const p = `p${i}`;
            const posNetP = (positiveNetByPeriod as any)?.[p] || 0;
            const priceP = (energyPrices[p] as number) || 0;
            const altPriceP = (alternativeEnergyPrices[p] as number) || 0;
            const includeTaxes = clientDetails?.includeTaxes;
            const taxPct = (clientDetails?.taxesPercentage as number) || 0;

            totalNetSpendingByPeriod[p] =
              posNetP * (includeTaxes ? priceP * (1 + taxPct / 100) : priceP) * oneBaseEnergyDiscountFactor;

            if (study.alternativeEnergyPrices) {
              alternativeTotalNetSpendingByPeriod[p] =
                posNetP * altPriceP + ((contractedPowerFinalCostByPeriod[p] as number) || 0);
            }
          }
          results.totalNetSpendingByPeriod = totalNetSpendingByPeriod;
          if (study.alternativeEnergyPrices) {
            results.alternativeTotalNetSpendingByPeriod = alternativeTotalNetSpendingByPeriod;
          }

          // Total net spending
          results.totalNetSpending =
            Object.values(totalNetSpendingByPeriod)
              .filter((v): v is number => typeof v === 'number')
              .reduce((a, b) => a + b, 0) + ((results.netPeakConsumptionCostPt as number) || 0);

          // Savings by period = raw - net
          const totalSavingsByPeriod: ByPeriodValues = {};
          for (let i = 1; i <= 6; i++) {
            const p = `p${i}`;
            totalSavingsByPeriod[p] =
              ((totalRawSpendingByPeriod[p] as number) || 0) - ((totalNetSpendingByPeriod[p] as number) || 0);
          }
          results.totalSavingsByPeriod = totalSavingsByPeriod;

          // Alternative savings by period
          if (study.alternativeEnergyPrices) {
            const altSavings: ByPeriodValues = {};
            for (let i = 1; i <= 6; i++) {
              const p = `p${i}`;
              altSavings[p] =
                ((totalRawSpendingByPeriod[p] as number) || 0) -
                ((alternativeTotalNetSpendingByPeriod[p] as number) || 0);
            }
            results.totalSavingsByPeriodAlternativeSavings = altSavings;
          }

          // Total savings
          results.totalSavings =
            Object.values(totalSavingsByPeriod)
              .filter((v): v is number => typeof v === 'number')
              .reduce((a, b) => a + b, 0) +
            (((results.rawPeakConsumptionCostPt as number) || 0) -
              ((results.netPeakConsumptionCostPt as number) || 0));

          // Total savings with alternative prices
          if (study.alternativeEnergyPrices) {
            results.totalSavingsAlternativePrices =
              Object.values(alternativeTotalNetSpendingByPeriod)
                .filter((v): v is number => typeof v === 'number')
                .reduce((a, b) => a + b, 0) +
              (((results.rawPeakConsumptionCostPt as number) || 0) -
                ((results.netPeakConsumptionCostPt as number) || 0));
          }

          // Excesses curve = (production - consumption), keep positive
          const excessesCurve = totalProdCurve
            .aggregatePowerCurve(consCurve.applyMultiplier(-1))
            .filterNegativeValues();
          results.excessesCurve = excessesCurve;

          // Excesses by period
          results.totalExcessesByPeriod = excessesCurve.aggregateByPeriod(periodDistribution);
          results.totalExcesses = Object.values(results.totalExcessesByPeriod as ByPeriodValues)
            .filter((v): v is number => typeof v === 'number')
            .reduce((a, b) => a + b, 0);
        }

        const result = updateStudy(filePath, (s) => {
          s.results = results;
          return undefined;
        });
        output(dateWarnings.length ? { ...result, warnings: dateWarnings } : result, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // ═══════════════════════════════════════════
  //  OPTIMIZE PEAK POWER
  // ═══════════════════════════════════════════

  studies
    .command('optimize-peakpower')
    .description(
      'Optimize peak power based on consumption.\n\n' +
      'Supports two modes:\n' +
      '  - Panel mode (default or when solarPanel is set): iterates peak power\n' +
      '  - Kit mode (when solarKit is set or --use-kits): evaluates available kits\n\n' +
      'Optimization criteria (pick one):\n' +
      '  --energy-savings <pct>     Target energy savings percentage\n' +
      '  --raw-consumption <pct>    Production as percentage of consumption\n' +
      '  --max-excesses <pct>       Max excesses as percentage of production\n' +
      '  --max-overproduction-months <n>  Max months with overproduction\n\n' +
      'Surface constraints:\n' +
      '  If surfaces have area + panel dimensions, max panels per surface is calculated.\n' +
      '  Without area, no surface constraint is applied (unlimited space).\n\n' +
      'Examples:\n' +
      '  suntropy studies optimize-peakpower --file study.json --energy-savings 70\n' +
      '  suntropy studies optimize-peakpower --file study.json --raw-consumption 100 --use-kits\n' +
      '  suntropy studies optimize-peakpower --file study.json --max-excesses 15'
    )
    .option('--file <path>', 'Study file path')
    .option('--energy-savings <pct>', 'Target energy savings %')
    .option('--raw-consumption <pct>', 'Target production as % of consumption')
    .option('--max-excesses <pct>', 'Max excesses as % of production')
    .option('--max-overproduction-months <n>', 'Max months with overproduction')
    .option('--use-kits', 'Force kit mode (fetch all active kits and select optimal)')
    .option('--apply', 'Apply the result to the study file (set peakpower/kit, recalculate production)')
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(studies);
        const filePath = resolveFile(opts);
        const study = readStudy(filePath);

        // Determine evaluation mode
        const evaluationMode: Record<string, number> = {};
        if (opts.energySavings !== undefined) evaluationMode.energyPercentageSavings = parseFloat(opts.energySavings);
        else if (opts.rawConsumption !== undefined) evaluationMode.rawConsumptionPercentage = parseFloat(opts.rawConsumption);
        else if (opts.maxExcesses !== undefined) evaluationMode.maxExcessesPercentage = parseFloat(opts.maxExcesses);
        else if (opts.maxOverproductionMonths !== undefined) evaluationMode.maxNumberOfOverproductionMonths = parseInt(opts.maxOverproductionMonths);
        else {
          // Default: 100% raw consumption (match consumption)
          evaluationMode.rawConsumptionPercentage = 100;
        }

        // Validate study has consumption and production
        const surfaces = study.surfaces as Record<string, unknown>[] | undefined;
        if (!surfaces?.length) {
          outputError(new Error('No surfaces in study. Use: studies add surface'));
          return;
        }
        const consumptionData = study.consumption as Record<string, unknown> | undefined;
        if (!consumptionData) {
          outputError(new Error('No consumption in study. Use: studies set consumption'));
          return;
        }

        // Check all surfaces have production
        const surfacesWithoutProduction = surfaces.filter((s) => !s.production);
        if (surfacesWithoutProduction.length > 0) {
          outputError(new Error(`${surfacesWithoutProduction.length} surface(s) without production. Use: studies calculate production --all-surfaces`));
          return;
        }

        const { PowerCurve } = await import('energy-types/lib/energy/classes/powerCurve.class.js');

        // Build consumption PowerCurve
        const cd = consumptionData as any;
        const consumptionCurve = new PowerCurve(cd.days || cd, cd.ignore0 ?? false, cd.identifier || 'consumption', cd.parseDate ?? false);
        const totalConsumption = consumptionCurve.getTotalAcumulate();

        // Build base production (1 kWp) for each surface
        const baseProduction: Record<string, any> = {};
        for (const surface of surfaces) {
          const sid = surface.surfaceId as string;
          const prodData = surface.production as any;
          const prodCurve = new PowerCurve(prodData.days || prodData, false, sid, false);
          const installedPower = (surface.installedPower as number) || 5000;
          // Normalize to 1kWp base
          baseProduction[sid] = prodCurve.applyMultiplier(1 / (installedPower / 1000));
        }

        // Determine mode: kit vs panel
        const useKits = opts.useKits || study.peakPowerIntroductionMode === 'solarKit';
        if (useKits) {
          // ── KIT MODE ──
          const phaseNumber = (study.phaseNumber as string) || 'single_phase';

          // Fetch all active kits
          let allKits: any[] = await invoke(KITS.allActive, global, undefined);

          // Filter by phase
          allKits = allKits.filter((k: any) => k.phaseNumber === phaseNumber && k.active !== false);

          // Check coplanar compatibility
          const isCoplanar = surfaces.every((s) => !(s.panelInclination as number));
          allKits = allKits.filter((k: any) =>
            isCoplanar === undefined ? true : isCoplanar === (k.coplanar === null ? true : k.coplanar)
          );

          // Sort by peak power ascending (smallest first)
          allKits.sort((a: any, b: any) =>
            (a.panelNumber * (a.kitSolarPanel?.peakPower || 0)) - (b.panelNumber * (b.kitSolarPanel?.peakPower || 0))
          );

          if (allKits.length === 0) {
            outputError(new Error('No compatible kits found for current phase/surface configuration'));
            return;
          }

          let selectedKit: any = null;
          let bestApproxKit: any = null;
          let bestApproxValue = -Infinity;
          let firstValidKit: any = null;
          const optimizationLog: Record<number, any> = {};

          for (const kit of allKits) {
            const kitPanel = kit.kitSolarPanel;
            if (!kitPanel) continue;

            // Distribute panels across surfaces
            let remainingPanels = kit.panelNumber || 0;
            const surfPanelCount: Record<string, number> = {};
            let fits = true;

            for (const surface of surfaces) {
              const sid = surface.surfaceId as string;
              const area = surface.area as number | undefined;
              let maxPanels: number;

              if (area && kitPanel.width && kitPanel.heigth) {
                // Calculate max panels from area
                maxPanels = calculateMaxPanels(
                  area,
                  kitPanel,
                  (surface.availableAreaPercentage as number) || 85,
                  (surface.panelInclination as number) || 0,
                  (surface.inclination as number) || 0,
                  (surface.panelPosition as string) || 'vertical',
                  resolveSurfaceCoordinates(surface, study)?.lat ?? 37,
                );
              } else {
                // No area constraint — unlimited
                maxPanels = remainingPanels;
              }

              const assigned = Math.min(remainingPanels, maxPanels);
              surfPanelCount[sid] = assigned;
              remainingPanels -= assigned;
            }

            if (remainingPanels > 0) continue; // Kit doesn't fit

            if (!firstValidKit) firstValidKit = kit;

            // Calculate production for this kit
            let totalProd: any = null;
            for (const surface of surfaces) {
              const sid = surface.surfaceId as string;
              const panelCount = surfPanelCount[sid] || 0;
              const surfPeakPower = (panelCount * kitPanel.peakPower) / 1000;
              const surfProd = baseProduction[sid].applyMultiplier(surfPeakPower);
              totalProd = totalProd ? totalProd.aggregatePowerCurve(surfProd) : surfProd;
            }

            const netConsumption = consumptionCurve.aggregatePowerCurve(totalProd.applyMultiplier(-1));
            const kitPeakPower = ((kit.panelNumber || 0) * kitPanel.peakPower) / 1000;
            const totalProdKwh = totalProd.getTotalAcumulate();

            // Evaluate criteria
            let criterionValue: number;
            let criterionMet = false;

            if (evaluationMode.energyPercentageSavings !== undefined) {
              const netFiltered = netConsumption.filterNegativeValues().getTotalAcumulate();
              criterionValue = ((totalConsumption - netFiltered) / totalConsumption) * 100;
              criterionMet = criterionValue >= evaluationMode.energyPercentageSavings;
            } else if (evaluationMode.rawConsumptionPercentage !== undefined) {
              criterionValue = (totalProdKwh / totalConsumption) * 100;
              criterionMet = criterionValue >= evaluationMode.rawConsumptionPercentage;
            } else if (evaluationMode.maxExcessesPercentage !== undefined) {
              const excessesCurve = netConsumption.filterPositiveValues();
              criterionValue = (excessesCurve.getTotalAcumulate() / totalProdKwh) * 100 * -1;
              criterionMet = criterionValue <= evaluationMode.maxExcessesPercentage;
            } else if (evaluationMode.maxNumberOfOverproductionMonths !== undefined) {
              const stats = netConsumption.calculateStatistics().statistics.anualMonthAccumulate;
              let byMonth = stats[Object.keys(stats).find((k) => k !== 'definition') || ''] || {};
              delete byMonth.yearly;
              criterionValue = Object.values(byMonth).filter((v: any) => v < 0).length;
              criterionMet = criterionValue <= evaluationMode.maxNumberOfOverproductionMonths;
            } else {
              criterionValue = 0;
            }

            optimizationLog[kit.idSolarKit] = {
              identifier: kit.identifier,
              peakPower: kitPeakPower,
              totalProduction: totalProdKwh,
              criterionValue,
              criterionMet,
              panelDistribution: surfPanelCount,
            };

            if (criterionValue > bestApproxValue) {
              bestApproxValue = criterionValue;
              bestApproxKit = kit;
            }

            if (criterionMet) {
              selectedKit = kit;
              break;
            }
          }

          if (!selectedKit) {
            selectedKit = bestApproxKit || firstValidKit;
          }

          const resultData: Record<string, unknown> = {
            mode: 'kit',
            evaluationMode,
            selectedKit: selectedKit ? {
              idSolarKit: selectedKit.idSolarKit,
              identifier: selectedKit.identifier,
              peakPower: ((selectedKit.panelNumber || 0) * (selectedKit.kitSolarPanel?.peakPower || 0)) / 1000,
              panelNumber: selectedKit.panelNumber,
              price: selectedKit.price,
            } : null,
            kitsEvaluated: Object.keys(optimizationLog).length,
            optimizationLog,
          };

          if (opts.apply && selectedKit) {
            updateStudy(filePath, (s) => {
              s.solarKit = selectedKit;
              s.peakPowerIntroductionMode = 'solarKit';
              s.solarPanel = undefined;
              s.solarInverters = undefined;
              s.peakPowerOptimizationMethod = evaluationMode;
              return undefined;
            });
            resultData.applied = true;
          }

          output(resultData, global);
        } else {
          // ── PANEL MODE ──
          const panel = study.solarPanel as Record<string, unknown> | undefined;
          if (!panel) {
            outputError(new Error('No solar panel set. Use: studies set panel --panel-id <id>'));
            return;
          }

          const panelPeakPower = (panel.peakPower as number) || 450;
          const panelWidth = (panel.width as number) || 1134;
          const panelHeight = (panel.heigth as number) || (panel.height as number) || 1762;
          const panelObj = { peakPower: panelPeakPower, width: panelWidth, heigth: panelHeight };

          // Calculate max peak power per surface
          const surfacesMaxPeakPower: Record<string, number> = {};
          let totalMaxPeakPower = 0;

          for (const surface of surfaces) {
            const sid = surface.surfaceId as string;
            const area = surface.area as number | undefined;

            if (area && panelWidth && panelHeight) {
              const maxPanels = calculateMaxPanels(
                area,
                panelObj,
                (surface.availableAreaPercentage as number) || 85,
                (surface.panelInclination as number) || 0,
                (surface.inclination as number) || 0,
                (surface.panelPosition as string) || 'vertical',
                resolveSurfaceCoordinates(surface, study)?.lat ?? 37,
              );
              surfacesMaxPeakPower[sid] = (maxPanels * panelPeakPower) / 1000;
            } else {
              // No area constraint — use large value (500 kWp per surface)
              surfacesMaxPeakPower[sid] = 500;
            }
            totalMaxPeakPower += surfacesMaxPeakPower[sid];
          }

          // Determine iteration direction and initial value
          const isAscending = evaluationMode.energyPercentageSavings !== undefined
            || evaluationMode.economicPercentageSavings !== undefined
            || evaluationMode.rawConsumptionPercentage !== undefined;

          let peakPower = isAscending ? panelPeakPower / 1000 : totalMaxPeakPower;
          const optimizationLog: Record<number, any> = {};
          let resultPeakPower: Record<string, number> = {};
          let lastResult: number | undefined;
          const MAX_ITERATIONS = 200;
          const TOLERANCE = 0.005;
          let correctionFactor = 1;
          let itersSinceCorrection = 0;

          for (let iter = 0; iter < MAX_ITERATIONS && peakPower > 0 && peakPower <= totalMaxPeakPower; iter++) {
            peakPower = parseFloat(peakPower.toFixed(2));
            itersSinceCorrection++;

            if (itersSinceCorrection >= 20) {
              correctionFactor += 1.1;
              itersSinceCorrection = 0;
            }

            // Calculate change rate
            let changeRate: number;
            if (peakPower < 20) changeRate = (panelPeakPower / 1000) * correctionFactor;
            else if (peakPower < 500) changeRate = 5 * correctionFactor;
            else changeRate = 50 * correctionFactor;

            // Distribute peak power across surfaces
            let remaining = peakPower;
            let totalProd: any = null;
            resultPeakPower = {};

            for (const surface of surfaces) {
              const sid = surface.surfaceId as string;
              const surfPP = Math.min(remaining, surfacesMaxPeakPower[sid]);
              remaining -= surfPP;
              resultPeakPower[sid] = surfPP;
              const surfProd = baseProduction[sid].applyMultiplier(surfPP);
              totalProd = totalProd ? totalProd.aggregatePowerCurve(surfProd) : surfProd;
            }

            const netConsumption = consumptionCurve.aggregatePowerCurve(totalProd.applyMultiplier(-1));
            const totalProdKwh = totalProd.getTotalAcumulate();

            // Evaluate criterion
            let criterionValue: number;
            let criterionMet = false;

            if (evaluationMode.energyPercentageSavings !== undefined) {
              const netFiltered = netConsumption.filterNegativeValues().getTotalAcumulate();
              criterionValue = ((totalConsumption - netFiltered) / totalConsumption) * 100;
              criterionMet = criterionValue >= evaluationMode.energyPercentageSavings;
            } else if (evaluationMode.rawConsumptionPercentage !== undefined) {
              criterionValue = (totalProdKwh / totalConsumption) * 100;
              criterionMet = criterionValue >= evaluationMode.rawConsumptionPercentage;
            } else if (evaluationMode.maxExcessesPercentage !== undefined) {
              const excessesCurve = netConsumption.filterPositiveValues();
              criterionValue = (excessesCurve.getTotalAcumulate() / totalProdKwh) * 100 * -1;
              criterionMet = criterionValue <= evaluationMode.maxExcessesPercentage;
            } else if (evaluationMode.maxNumberOfOverproductionMonths !== undefined) {
              const stats = netConsumption.calculateStatistics().statistics.anualMonthAccumulate;
              let byMonth = stats[Object.keys(stats).find((k) => k !== 'definition') || ''] || {};
              delete byMonth.yearly;
              criterionValue = Object.values(byMonth).filter((v: any) => v < 0).length;
              criterionMet = criterionValue <= evaluationMode.maxNumberOfOverproductionMonths;
            } else {
              criterionValue = 0;
            }

            optimizationLog[peakPower] = {
              totalProduction: totalProdKwh,
              criterionValue,
              criterionMet,
              surfacesPeakpower: { ...resultPeakPower },
            };

            if (criterionMet) break;

            // Tolerance check — stop if no meaningful progress
            if (isAscending && lastResult !== undefined && lastResult * (1 + TOLERANCE) >= criterionValue) {
              break;
            }
            lastResult = criterionValue;

            peakPower += isAscending ? changeRate : -changeRate;
          }

          // Compute final totals
          const totalOptimizedPeakPower = Object.values(resultPeakPower).reduce((a, b) => a + b, 0);
          const totalPanels = Math.round(totalOptimizedPeakPower / (panelPeakPower / 1000));

          const resultData: Record<string, unknown> = {
            mode: 'panel',
            evaluationMode,
            optimizedPeakPower: parseFloat(totalOptimizedPeakPower.toFixed(2)),
            estimatedPanels: totalPanels,
            surfacesPeakpower: resultPeakPower,
            iterations: Object.keys(optimizationLog).length,
            optimizationLog,
          };

          if (opts.apply) {
            updateStudy(filePath, (s) => {
              const surfs = s.surfaces as Record<string, unknown>[] | undefined;
              if (surfs) {
                for (const surf of surfs) {
                  const sid = surf.surfaceId as string;
                  if (resultPeakPower[sid] !== undefined) {
                    const surfPanels = Math.round(resultPeakPower[sid] / (panelPeakPower / 1000));
                    surf.panelNumber = surfPanels;
                    surf.installedPower = resultPeakPower[sid] * 1000;
                  }
                }
              }
              s.peakPowerOptimizationMethod = evaluationMode;
              return 'surfaces';
            });
            resultData.applied = true;
          }

          output(resultData, global);
        }
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // ═══════════════════════════════════════════
  //  COMMENTS
  // ═══════════════════════════════════════════

  // --- add comment (local study file) ---
  studies
    .command('add-comment')
    .description(
      'Add a comment to the local study file.\n' +
      'Example: suntropy studies add-comment --file study.json --content "Panel layout reviewed"'
    )
    .option('--file <path>', 'Study file path')
    .requiredOption('--content <text>', 'Comment text')
    .action(async (opts) => {
      try {
        const result = updateStudy(resolveFile(opts), (study) => {
          const comments = (study.comments || []) as Record<string, unknown>[];
          comments.push(createComment('commented', opts.content));
          study.comments = comments;
          return undefined;
        });
        output(result, getGlobalOpts(studies));
      } catch (err) {
        outputError(err instanceof Error ? err : new Error(String(err)));
      }
    });

  // --- comment (API — add to existing study in backend) ---
  studies
    .command('comment <studyId>')
    .description(
      'Add a comment to an existing study via API.\n' +
      'Example: suntropy studies comment abc123 --content "Revisado por agente"'
    )
    .requiredOption('--content <text>', 'Comment text')
    // Hidden flags for the "Tag de Alexandria en comentarios" workflow (sprint
    // Suntropy AI). They are intentionally omitted from --help / docs: the
    // Alexandria agent is instructed to use them in that specific workflow only.
    // - `--as-alexandria` signs the comment as Alexandria.
    // - `--reply-to-user`/`--reply-to-name` prepend a mention `@[name](userUID)`
    //   with the markup the backend parses to notify that user.
    .addOption(new Option('--as-alexandria').hideHelp())
    .addOption(new Option('--reply-to-user <userUID>').hideHelp())
    .addOption(new Option('--reply-to-name <name>').hideHelp())
    .action(async (studyId, opts) => {
      try {
        assertStudyObjectId(studyId);
        const global = getGlobalOpts(studies);
        const comment = createComment('commented', opts.content, {
          asAlexandria: Boolean(opts.asAlexandria),
          replyToUser: opts.replyToUser,
          replyToName: opts.replyToName,
        });
        const { study: savedStudy, comment: sent } = await invoke(STUDIES.comment, global, { studyId, comment });
        // The endpoint returns the FULL updated study (and an EMPTY body when the
        // study isn't found). Keep the guard so we never report a non-saved
        // comment as success, but DON'T dump the whole study: emit a compact
        // confirmation of the comment that was created.
        const saved = assertFound(savedStudy, 'Solar study', studyId) as {
          comments?: unknown[];
        };
        output(
          {
            success: true,
            message: `Comentario añadido al estudio ${studyId}`,
            studyId,
            commentsCount: Array.isArray(saved.comments)
              ? saved.comments.length
              : undefined,
            comment: {
              type: sent.type,
              creationUserUID: sent.creationUserUID,
              creationTimestamp: sent.creationTimestamp,
              aiGenerated: sent.aiGenerated ?? false,
              content: sent.content,
            },
          },
          global,
        );
      } catch (err) {
        outputError(handleApiError(err));
      }
    });
}

// ─── Helpers ───

/** Generate consumption curve from REE profile + period/monthly data using energy-types */
async function generateFromProfile(
  global: OutputOptions & Record<string, unknown>,
  tariff: string,
  market: string,
  year: number,
  mode: 'CONSUMPTION_BY_PERIOD' | 'MONTH_CONSUMPTION' | 'MONTHLY_BY_PERIOD',
  data: unknown,
): Promise<unknown> {
  // 1. Fetch REE profile
  const profileData: any = await invoke(REFERENCE.reeProfiles, global, {
    startDate: `${year}-01-01`,
    endDate: `${year}-12-31`,
    tariff,
    type: 'Final',
    market,
  });
  const profile = profileData?.profile || profileData;
  if (!profile || !Array.isArray(profile) || profile.length === 0) {
    throw new Error('Failed to fetch REE profiles');
  }

  // 2. Import energy-types
  const { applyProfileToConsumption, ConsumptionIntroductionModes } =
    await import('energy-types/lib/energy/calculations/applyProfileToConsumption.js');

  if (mode === 'CONSUMPTION_BY_PERIOD') {
    // Need period distribution
    const tariffIdMap: Record<string, number> = { '2.0TD': 13, '3.0TD': 14, '6.1TD': 15 };
    const tariffId = tariffIdMap[tariff] || 14;
    const periodDistribution = await invoke(REFERENCE.periods, global, {
      tariffId,
      zoneId: 1,
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      market,
    });

    const result = applyProfileToConsumption(
      ConsumptionIntroductionModes.CONSUMPTION_BY_PERIOD,
      profile,
      data,
      periodDistribution,
    );
    return result;

  } else if (mode === 'MONTH_CONSUMPTION') {
    // Transform flat {month: value} into {year: {month: value}} expected by energy-types
    const flatData = data as Record<string, number>;
    const yearMonthData: Record<number, Record<number, number>> = { [year]: {} };
    for (const [month, value] of Object.entries(flatData)) {
      yearMonthData[year][parseInt(month)] = value;
    }
    const result = applyProfileToConsumption(
      ConsumptionIntroductionModes.MONTH_CONSUMPTION,
      profile,
      yearMonthData,
    );
    return result;

  } else if (mode === 'MONTHLY_BY_PERIOD') {
    // For monthly by period, we need to process month by month
    // This is more complex — for now, use the MONTH_CONSUMPTION as fallback
    // with aggregated monthly totals
    const monthlyData = data as Record<string, Record<string, number>>;
    const monthTotals: Record<string, number> = {};
    for (const [month, periods] of Object.entries(monthlyData)) {
      monthTotals[month] = Object.values(periods).reduce((a, b) => a + b, 0);
    }
    const result = applyProfileToConsumption(
      ConsumptionIntroductionModes.MONTH_CONSUMPTION,
      profile,
      monthTotals,
    );
    return result;
  }

  throw new Error(`Unknown consumption mode: ${mode}`);
}

/** Calculate max panels that fit in an area (replicates frontend calculateSolarPanelsInArea) */
function calculateMaxPanels(
  areaM2: number,
  panel: { width: number; heigth: number; peakPower?: number },
  availablePercentage: number,
  panelInclination: number,
  surfaceInclination: number,
  panelPosition: string,
  latitude: number,
): number {
  const { heigth, width } = panel;
  // Convert m² to mm² and apply available percentage
  let area = areaM2 * 1000000 * (availablePercentage / 100);
  const x = 1 / Math.atan(61 - (latitude - surfaceInclination));
  let totalPanelNumber: number;

  if (panelPosition === 'horizontal') {
    const h = width * Math.asin(panelInclination * (Math.PI / 180));
    const minimumDistance = x * h;
    const panelArea = (heigth + 20) * (width + minimumDistance);
    totalPanelNumber = area / panelArea;
  } else {
    const h = heigth * Math.asin(panelInclination * (Math.PI / 180));
    const minimumDistance = x * h;
    const panelArea = (width + 20) * (heigth + minimumDistance);
    totalPanelNumber = area / panelArea;
  }

  return isNaN(totalPanelNumber) ? 0 : Math.floor(totalPanelNumber);
}

/** Collector for repeatable --asset <id:qty> */
function collectAssets(value: string, previous: { id: number; quantity: number }[]): { id: number; quantity: number }[] {
  const [idStr, qtyStr] = value.split(':');
  const id = parseInt(idStr);
  const quantity = qtyStr ? parseInt(qtyStr) : 1;
  if (isNaN(id)) throw new Error(`Invalid asset format: "${value}". Use <id>:<quantity>`);
  return [...previous, { id, quantity }];
}

/** Fetch period distribution from periods service (needed for economic calculations) */
async function fetchPeriodDistribution(
  study: Study,
  global: OutputOptions & Record<string, unknown>,
): Promise<unknown[] | null> {
  const atrTariff = study.atrTariff as Record<string, unknown> | undefined;
  const geoZone = study.geographicalZone as Record<string, unknown> | undefined;
  if (!atrTariff) return null;

  const tariffId = atrTariff.idTarifaATR as number;
  const zoneId = (geoZone?.idZona as number) || 1;
  const market = (study.market as string) || 'es';
  // Periods of the consumption dates: aggregateByPeriod matches days by exact date, so a
  // distribution of another year leaves every consumption day without a period.
  const range = curveDateRange(study.consumption as { days?: unknown[] } | undefined);
  const year = new Date().getFullYear();

  try {
    const data = await invoke(REFERENCE.periods, global, {
      tariffId,
      zoneId,
      startDate: range?.startDate ?? `${year}-01-01`,
      endDate: range?.endDate ?? `${year}-12-31`,
      market,
    });
    if (Array.isArray(data) && data.length > 0) return data;
    return null;
  } catch {
    return null;
  }
}

interface CreateCommentExtra {
  /** Sign the comment as Alexandria (AI assistant) instead of the active user. */
  asAlexandria?: boolean;
  /** userUID to mention at the start of the comment so the backend notifies them. */
  replyToUser?: string;
  /** Display name for the mentioned user (defaults to the userUID). */
  replyToName?: string;
}

/** Create a study comment (replicates frontend createNewComment) */
function createComment(
  type: string,
  content?: string,
  extra?: CreateCommentExtra
): Record<string, unknown> {
  const config = loadConfig();
  const profile = getActiveProfile(config);
  const autoContent: Record<string, string> = {
    created: 'Estudio creado via CLI',
    modified: 'Estudio actualizado via CLI',
  };

  let body = content || autoContent[type] || '';
  // Prepend a mention so the backend parses it and notifies the user. The
  // markup must match react-mentions / the backend regex: @[name](userUID).
  if (extra?.replyToUser) {
    const name = extra.replyToName || extra.replyToUser;
    body = `@[${name}](${extra.replyToUser}) ${body}`.trim();
  }

  const comment: Record<string, unknown> = {
    content: body,
    type,
    creationTimestamp: new Date().toISOString(),
    creationUserUID: extra?.asAlexandria
      ? 'alexandria'
      : profile.userUID || 'cli-agent',
  };
  // Mark AI-authored comments so the frontend renders them as Alexandria.
  if (extra?.asAlexandria) {
    comment.aiGenerated = true;
  }
  return comment;
}
