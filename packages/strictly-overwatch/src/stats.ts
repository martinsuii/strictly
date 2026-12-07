/**
 * Small, allocation-conscious statistical helpers.
 *
 * Robust statistics (median/MAD) are used instead of mean/σ for baselines so a
 * single absurdly good or bad match cannot move the baseline enough to matter.
 *
 * @packageDocumentation
 */

/** Arithmetic mean. Returns `0` for an empty list. */
export const mean = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
};

/** Population standard deviation. Returns `0` for fewer than two values. */
export const stddev = (values: readonly number[]): number => {
  if (values.length < 2) return 0;
  const average = mean(values);
  let sumSquares = 0;
  for (const value of values) {
    const delta = value - average;
    sumSquares += delta * delta;
  }
  return Math.sqrt(sumSquares / values.length);
};

/**
 * Median. Copies and sorts, which is fine because it runs once per match over a
 * bounded history (≤ `historySize`, default 50).
 */
export const median = (values: readonly number[]): number => {
  const n = values.length;
  if (n === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(n / 2);
  if (n % 2 === 1) return sorted[middle] ?? 0;
  const lower = sorted[middle - 1] ?? 0;
  const upper = sorted[middle] ?? 0;
  return (lower + upper) / 2;
};

/** Median absolute deviation (raw; multiply by 1.4826 for a σ estimate). */
export const medianAbsoluteDeviation = (values: readonly number[], center?: number): number => {
  if (values.length === 0) return 0;
  const pivot = center ?? median(values);
  const deviations = values.map((value) => Math.abs(value - pivot));
  return median(deviations);
};

/** MAD scaled to a consistent σ estimate for normal data. */
export const robustSigma = (values: readonly number[]): number =>
  medianAbsoluteDeviation(values) * 1.4826;

/** Clamp `value` into `[min, max]`. */
export const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

/** Round to four decimals for stable, compact event payloads. */
export const round4 = (value: number): number =>
  Number.isFinite(value) ? Math.round(value * 10_000) / 10_000 : 0;
