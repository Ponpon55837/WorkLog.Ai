export interface WorkValues {
  executions?: number;
  rows?: number;
  bytes?: number;
  vmSteps?: number;
  changes?: number;
  appliesToUnits?: number;
  ftsSegments?: number;
  aggregatedRows?: number;
}
export interface PendingMark {
  reason: string;
  issue: string;
  /** A release version (x.y.z), at most the next minor release. */
  until: string;
}
export interface BaselineCase extends WorkValues {
  pending?: PendingMark;
  raised?: Array<{ measure: string; from: number; to: number; issue: string; reason: string }>;
}
export interface RetiredCase {
  name: string;
  issue: string;
  reason: string;
  renamedTo?: string;
}
export interface WorkBaselineCases {
  cases?: Record<string, BaselineCase>;
  retired?: RetiredCase[];
}
export interface WorkClock {
  version: string;
}
export declare const CURRENT_PHASE: number;
export declare function phaseEnded(phase: unknown): string | undefined;
export declare const GROWTH: { executionsSlack: number; vmFactor: number; vmSlack: number };
export declare const BASELINE_TOLERANCE: Record<keyof WorkValues, { factor: number; cap: number; slack: number }>;
export declare const BASELINE_MEASURES: Array<keyof WorkValues>;
export declare function workClock(repositoryRoot: string): WorkClock;
export declare function workGrowth(
  small: { statements: number; vmSteps?: number },
  big: { statements: number; vmSteps?: number },
): string | undefined;
export declare function finalizeWorkGrowth(
  small: { rows: number; vmSteps?: number },
  large: { rows: number; vmSteps?: number },
  largest: string,
): string | undefined;
export declare function toleranceBand(measure: keyof WorkValues, baseline: number): { low: number; high: number };
export declare function pendingProblem(name: string, pending: unknown, clock: WorkClock): string | undefined;
export declare function compareToBaseline(
  baselineCases: Record<string, BaselineCase>,
  measuredCases: Record<string, WorkValues>,
  clock: WorkClock,
): { regressions: string[]; stale: string[]; missing: string[] };
export declare function pendingProblems(baseline: WorkBaselineCases, clock: WorkClock): string[];
export type StatState = "no-stats" | "analyzed";
export interface ScaleWork {
  statements?: number;
  vmSteps?: number;
  rows?: number;
  aggregatedRows?: number;
  bytes?: number;
}
export interface KnownScaleViolation {
  gate: string;
  phase: number;
  issue?: string;
  note?: string;
  onlyAt?: string;
  at?: Record<string, Partial<Record<StatState, ScaleWork>>>;
  raised?: Array<{
    tier: string;
    state: StatState;
    measure: string;
    from: number;
    to: number;
    issue: string;
    reason: string;
  }>;
}
export declare const CEILING_MEASURES: Record<string, Array<[keyof ScaleWork, keyof WorkValues]>>;
export declare function recordFileProblems(kind: "baseline" | "ceilings", file: unknown): string[];
export interface LedgerVersion<File> {
  label: string;
  file: File;
}
export declare function ledgerProblems(
  kind: "baseline",
  history: Array<LedgerVersion<WorkBaselineCases>>,
  head: WorkBaselineCases,
): string[];
export declare function ledgerProblems(
  kind: "ceilings",
  history: Array<LedgerVersion<Record<string, KnownScaleViolation[]>>>,
  head: Record<string, KnownScaleViolation[]>,
): string[];
export declare function readKnownViolations(text: string, label?: string): Record<string, KnownScaleViolation[]>;
export declare function knownCeilingProblems(
  name: string,
  entry: KnownScaleViolation,
  tier: string,
  work: (state: StatState) => ScaleWork | undefined,
): string[];
export declare const STAT_STATES: StatState[];
export declare function setStatState(
  db: { exec(sql: string): void; prepare(sql: string): { get(): unknown } },
  state: StatState,
): void;
