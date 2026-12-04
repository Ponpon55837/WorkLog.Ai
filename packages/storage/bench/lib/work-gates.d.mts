export interface WorkValues {
  executions?: number;
  rows?: number;
  bytes?: number;
  vmSteps?: number;
  appliesToUnits?: number;
}
export interface BaselineCase extends WorkValues {
  pending?: string;
  raised?: Array<{ measure: string; from: number; to: number; issue: string; reason: string }>;
}
export declare const GROWTH: { executionsSlack: number; vmFactor: number; vmSlack: number };
export declare const BASELINE_TOLERANCE: Record<keyof WorkValues, { factor: number; slack: number }>;
export declare const BASELINE_MEASURES: Array<keyof WorkValues>;
export declare function workGrowth(
  small: { statements: number; vmSteps?: number },
  big: { statements: number; vmSteps?: number },
): string | undefined;
export declare function toleranceBand(measure: keyof WorkValues, baseline: number): { low: number; high: number };
export declare function compareToBaseline(
  baselineCases: Record<string, BaselineCase>,
  measuredCases: Record<string, WorkValues>,
): { regressions: string[]; stale: string[]; missing: string[] };
export declare function unexplainedRaises(
  base: { cases?: Record<string, BaselineCase> },
  head: { cases?: Record<string, BaselineCase> },
): string[];
export type StatState = "no-stats" | "analyzed";
export declare const STAT_STATES: StatState[];
export declare function setStatState(
  db: { exec(sql: string): void; prepare(sql: string): { get(): unknown } },
  state: StatState,
): void;
