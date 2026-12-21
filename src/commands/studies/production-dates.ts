/**
 * Dates of the production curve of a solar study, matched to its consumption curve.
 *
 * Without a battery, the results cross consumption and production day by day by exact date
 * (energy-types `aggregatePowerCurve`, `aggregateByPeriod`). A production curve of another
 * year never meets the consumption, so the whole production becomes excess and the saving is 0.
 *
 * Frontend parity: Production.tsx `handleCalculateProduction` asks the backend for the year of
 * the first consumption day (or last year when there is no consumption), passes the consumption
 * range as startDate/endDate (the backend then returns one production day per consumption day,
 * `adaptProductionCurveToDateRange`) and finally aligns the curve with `alignPowerCurveDates`.
 */

export interface DayLike {
  date: string;
  valuesList?: Record<string, number>;
  [key: string]: unknown;
}

interface CurveLike {
  days?: unknown[];
}

/** YYYY-MM-DD of a curve day ('2025-01-01' or '2025-01-01T00:00:00.000Z'). */
const dayOf = (date: unknown): string | undefined =>
  typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : undefined;

const datesOf = (curve: CurveLike | undefined): string[] =>
  (curve?.days ?? [])
    .map((d) => dayOf((d as DayLike | null | undefined)?.date))
    .filter((d): d is string => d !== undefined);

/** First and last day of a curve, as YYYY-MM-DD, or null when it has no dated days. */
export function curveDateRange(curve: CurveLike | undefined): { startDate: string; endDate: string; days: number } | null {
  const dates = datesOf(curve);
  if (!dates.length) return null;
  const sorted = [...dates].sort();
  return { startDate: sorted[0], endDate: sorted[sorted.length - 1], days: new Set(dates).size };
}

/**
 * Year and date range to request production for a study (frontend parity).
 * With consumption: its year and its range. Without: the year before `now`, no range.
 */
export function productionRequestDates(
  consumption: CurveLike | undefined,
  now: Date = new Date(),
): { year: number; startDate?: string; endDate?: string } {
  const range = curveDateRange(consumption);
  if (!range) return { year: now.getFullYear() - 1 };
  return { year: parseInt(range.startDate.slice(0, 4), 10), startDate: range.startDate, endDate: range.endDate };
}

/**
 * The production curve with exactly the dates of the consumption curve: for every consumption
 * day, the production day with the same month and day, dated as the consumption day. Covers
 * what the backend range adaptation plus `alignPowerCurveDates` do in the app, and also a
 * backend that ignored the range (other year, 29-feb of a leap year that consumption lacks).
 * A 29-feb consumption day takes 28-feb production when the production has no 29-feb.
 * Without consumption days the production is returned as it came.
 */
export function alignProductionToConsumption(
  productionDays: unknown[] | undefined,
  consumption: CurveLike | undefined,
): DayLike[] {
  const production = (productionDays ?? []).filter(
    (d): d is DayLike => !!d && typeof d === 'object' && dayOf((d as DayLike).date) !== undefined,
  );
  const consumptionDates = datesOf(consumption);
  if (!consumptionDates.length) return production;

  const byMonthDay = new Map<string, DayLike>();
  for (const day of production) {
    const key = dayOf(day.date)!.slice(5);
    if (!byMonthDay.has(key)) byMonthDay.set(key, day);
  }

  const aligned: DayLike[] = [];
  for (const date of consumptionDates) {
    const monthDay = date.slice(5);
    const source = byMonthDay.get(monthDay) ?? (monthDay === '02-29' ? byMonthDay.get('02-28') : undefined);
    if (!source) continue;
    aligned.push({ ...source, date, valuesList: { ...(source.valuesList ?? {}) } });
  }
  return aligned;
}

/**
 * Warning when a production curve does not share its dates with the consumption curve, or null
 * when every consumption day has production. `label` names the curve in the message.
 */
export function dateMismatchWarning(
  consumption: CurveLike | undefined,
  production: CurveLike | undefined,
  label: string,
): string | null {
  const consumptionDates = new Set(datesOf(consumption));
  const productionDates = new Set(datesOf(production));
  if (!consumptionDates.size || !productionDates.size) return null;
  let shared = 0;
  for (const d of consumptionDates) if (productionDates.has(d)) shared++;
  if (shared === consumptionDates.size && shared === productionDates.size) return null;
  const c = curveDateRange(consumption)!;
  const p = curveDateRange(production)!;
  return (
    `${label} covers ${p.startDate}..${p.endDate} (${p.days} days) but consumption covers ` +
    `${c.startDate}..${c.endDate} (${c.days} days); only ${shared} dates match, so the rest of the ` +
    `production counts as excess. Recalculate it with: suntropy studies calculate production --all-surfaces`
  );
}
