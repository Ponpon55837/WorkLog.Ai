import { reactive } from "vue";

export const REPORT_ROW_BATCH = 100;

/** A section of a report lists this many rows and then a batch more each time it is asked. */
export function useRowLimit(): { limit: (key: string) => number; more: (key: string) => void } {
  const limits = reactive(new Map<string, number>());
  const limit = (key: string): number => limits.get(key) ?? REPORT_ROW_BATCH;

  return { limit, more: (key) => limits.set(key, limit(key) + REPORT_ROW_BATCH) };
}
