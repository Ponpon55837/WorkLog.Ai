/** The fewest samples with one beyond the percentile, p95 <= 1 - 1/20 and p99 <= 1 - 1/100: with fewer it is the maximum. */
export const PERCENTILE_SAMPLES = { p95: 20, p99: 100 };

/**
 * Nearest rank, as an index: the smallest value with at least `percent` of the samples at or below it.
 * @param {number} count @param {number} percent
 */
function rankOf(count, percent) {
  return Math.max(0, Math.ceil((count * percent) / 100) - 1);
}

/**
 * Count, median and largest, and a percentile only when there are samples enough for it (the field is absent, not 0).
 * @param {readonly number[]} values
 * @returns {{ count: number, median?: number, p95?: number, p99?: number, max?: number }}
 */
export function describeSamples(values) {
  const sorted = Float64Array.from(values).sort();
  const count = sorted.length;
  if (count === 0) return { count };
  return {
    count,
    median: sorted[rankOf(count, 50)],
    ...(count >= PERCENTILE_SAMPLES.p95 && { p95: sorted[rankOf(count, 95)] }),
    ...(count >= PERCENTILE_SAMPLES.p99 && { p99: sorted[rankOf(count, 99)] }),
    max: sorted[count - 1],
  };
}
