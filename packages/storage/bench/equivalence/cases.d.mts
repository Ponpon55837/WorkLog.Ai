import type { Projection } from "./classify.mjs";

/** What a case may read beside the store and its input: the database the harness holds, and the build it runs. */
export interface CaseContext {
  db: any;
  buildRoot?: string;
}
export interface EquivalenceCase {
  name: string;
  sincePhase: number;
  compare: "set" | "sequence";
  base: (store: unknown, input: unknown, context?: CaseContext) => Projection;
  branch: (store: unknown, input: unknown, context?: CaseContext) => Projection;
  /** What each build is asked about: undefined when the database has nothing for the case. */
  select: (db: any) => unknown;
  /** The answer the database itself gives, by SQL, for the cases that have one. */
  truth?: (db: any, input: unknown, context?: CaseContext) => Projection;
  /** The case reads this many days after the pinned now. */
  daysAfterNow?: number;
  /** false: a write case, not timed. */
  timed?: false;
}
export declare const CASES: EquivalenceCase[];
