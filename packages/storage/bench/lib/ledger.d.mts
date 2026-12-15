export type LedgerEvent = {
  to?: Record<string, unknown>;
  retired?: true;
  issue: string;
  reason: string;
  pending?: { until: string };
};
export type Sequences = Map<string, LedgerEvent[]>;
export declare function canonical(value: unknown): string;
export declare function isTombstone(event: unknown): boolean;
export declare function foldLog(log: unknown): {
  values: Record<string, any>;
  retired: boolean;
  pending?: { until: string; reason: string; issue: string };
};
export declare function firstMissing(small: unknown[], big: unknown[]): number;
export declare function logProblems(
  name: string,
  log: unknown,
  valueProblem: (measure: string, value: unknown) => string | undefined,
): string[];
export declare function historyProblems(
  versions: Array<{ label: string; sequences: Sequences }>,
  head: Sequences,
): string[];
