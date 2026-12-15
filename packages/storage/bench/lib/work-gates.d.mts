import type { LedgerEvent, Sequences } from "./ledger.mjs";
import type { foldLog } from "./ledger.mjs";

export interface WorkValues {
  executions?: number;
  rows?: number;
  bytes?: number;
  vmSteps?: number;
  changes?: number;
  appliesToUnits?: number;
  ftsSegments?: number;
  aggregatedRows?: number;
  result?: string;
}
export interface Band {
  factor: number;
  cap: number;
  slack: number;
}
export type Tolerance = Record<string, Band>;
/** The work baseline: a table of sequences (a case's name, or `(tolerance)`, `(measuredWith)`, `(fixture)`). */
export type Ledger = Record<string, LedgerEvent[]>;
export interface WorkClock {
  version: string;
}
export declare const CURRENT_PHASE: number;
export declare const LAST_PHASE: number;
export declare function phaseProblem(phase: unknown): string | undefined;
export declare function phaseEnded(phase: unknown): string | undefined;
export declare const fold: (name: string, log: unknown) => ReturnType<typeof foldLog>;
export declare const foldExcuse: (log: unknown) => ReturnType<typeof foldLog>;
export declare const foldTier: (gate: string, log: unknown) => ReturnType<typeof foldLog>;
export declare const GROWTH: { executionsSlack: number; vmFactor: number; vmSlack: number };
export declare const BASELINE_MEASURES: Array<keyof WorkValues>;
export declare const WORK_MEASURES: Array<keyof WorkValues>;
export declare const TOLERANCE: string;
export declare const MEASURED_WITH: string;
export declare const FIXTURE: string;
export declare function toleranceOf(file: unknown): Tolerance;
export declare function toleranceBand(
  measure: string,
  baseline: number,
  tolerance: Tolerance,
): { low: number; high: number };
export declare function repositoryTolerance(): Tolerance;
export declare function movedBeyond(measure: string, was: unknown, value: unknown, tolerance: Tolerance): boolean;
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
export declare function pendingProblem(name: string, pending: unknown, clock: WorkClock): string | undefined;
export declare function pendingProblems(baseline: unknown, clock: WorkClock): string[];
export declare function compareToLedger(
  ledger: Ledger,
  measured: Record<string, WorkValues>,
  clock: WorkClock,
  only?: string,
): { regressions: string[]; stale: string[]; missing: string[] };
export declare function engineProblem(
  ledger: Ledger,
  now: { node: string; sqlite: string | undefined },
): string | undefined;
export declare function updateLedger(
  ledger: Ledger,
  measured: Record<string, WorkValues>,
  options: {
    reason?: string;
    issue?: string;
    retire?: string[];
    clock: WorkClock;
    engine: { node: string; sqlite: string | undefined };
    fixture?: { fixture: string; sessions: number };
    conflicts?: Set<string>;
  },
): { refusals: string[]; ledger?: Ledger };
export interface ScaleWork {
  statements?: number;
  vmSteps?: number;
  rows?: number;
  aggregatedRows?: number;
  bytes?: number;
}
export interface KnownScaleViolation {
  gate: string;
  /** The entry's phase and `onlyAt` tier as events; their `issue` and `reason` say why the gate is excused. */
  excuse: LedgerEvent[];
  at?: Record<string, LedgerEvent[]>;
}
export type KnownViolations = Record<string, KnownScaleViolation[]>;
export declare function scopeOf(entry: unknown): { phase: number | undefined; onlyAt: string | undefined };
export declare const CEILING_MEASURES: Record<string, Array<[keyof ScaleWork, keyof WorkValues]>>;
export declare function liveViolations(known: KnownViolations): KnownViolations;
export declare function ceilingOf(entry: KnownScaleViolation, tier: string): ScaleWork | undefined;
export declare function knownCeilingProblems(
  name: string,
  entry: KnownScaleViolation,
  tier: string,
  now: ScaleWork,
  tolerance?: Tolerance,
): string[];
export declare function recordCeilingMoves(
  known: KnownViolations,
  tiers: (name: string, entry: KnownScaleViolation) => Record<string, ScaleWork>,
  options?: { reason?: string; issue?: string; conflicts?: Set<string> },
  tolerance?: Tolerance,
): { knownViolations: KnownViolations; refusals: string[] };
export declare function legacyProblems(
  records: Array<{
    sequence: string;
    measure?: string;
    to?: unknown;
    issue?: string;
    reason?: string;
    retired?: boolean;
  }>,
  head: Sequences,
  valid: (sequence: string, event: unknown) => boolean,
): string[];
export interface LedgerFile {
  path: string;
  sequences: (file: unknown) => Sequences;
  valid: (file: unknown) => (sequence: string, event: unknown) => boolean;
  problems: (file: unknown) => string[];
  newEventProblems: (file: unknown, isOld: (sequence: string, event: unknown) => boolean) => string[];
  isLegacy: (file: unknown) => boolean;
  legacyRecords: (file: unknown) => Parameters<typeof legacyProblems>[0];
}
export declare const LEDGER_FILES: LedgerFile[];
export declare function readKnownViolations(text: string, label?: string): KnownViolations;
export declare function readLedger(text: string, label?: string): Ledger;
export declare const JOB_TIERS: Record<string, string[]>;
