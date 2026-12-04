/** High-resolution timer helpers for the benchmark. */

/** Milliseconds since process start, at sub-microsecond resolution. */
export const hrNow = (): number => Number(process.hrtime.bigint()) / 1e6;

/** Wall-clock milliseconds. */
export const nowMs = (): number => Date.now();
