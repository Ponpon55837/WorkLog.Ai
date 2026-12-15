export type LedgerEvent = {
  to?: Record<string, unknown>;
  retired?: true;
  issue: string;
  reason: string;
  pending?: { until: string };
};
export type Sequences = Map<string, LedgerEvent[]>;
export type ValueProblem = (measure: string, value: unknown) => string | undefined;
export type LedgerConflict = {
  sequence: string;
  measure: string;
  index: number;
  event: unknown;
  value: string;
  to: string;
};
export declare function canonical(value: unknown): string;
export declare function isTombstone(event: unknown): boolean;
export declare function eventProblems(event: unknown, valueProblem?: ValueProblem): string[];
export declare function isValid(event: unknown, valueProblem?: ValueProblem): boolean;
export declare function foldLog(
  log: unknown,
  valueProblem?: ValueProblem,
): {
  values: Record<string, any>;
  retired: boolean;
  pending?: { until: string; reason: string; issue: string };
};
export declare const PENDING: string;
export declare function conflictKey(sequence: string, measure: string): string;
export declare function conflictSequence(key: string): string;
export declare function valueConflicts(
  versions: Array<{ label: string; sequences: Sequences }>,
  head: Sequences,
  valid?: (sequence: string, event: unknown) => boolean,
): LedgerConflict[];
export declare function historyProblems(
  versions: Array<{ label: string; sequences: Sequences }>,
  head: Sequences,
  valid?: (sequence: string, event: unknown) => boolean,
): string[];
export declare function logShapeProblems(name: string, log: unknown): string[];
export declare function eventsProblems(
  name: string,
  log: unknown,
  valueProblem?: ValueProblem,
  judged?: (event: unknown) => boolean,
): string[];
export declare function logProblems(name: string, log: unknown, valueProblem?: ValueProblem): string[];
