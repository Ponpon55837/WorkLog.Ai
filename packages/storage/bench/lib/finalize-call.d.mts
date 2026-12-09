import type { DatabaseSync } from "node:sqlite";
import type { FinalizeSessionInput } from "@work-intelligence/schema";

export interface FinalizeReferences {
  parentSessionId: string;
  relatedSessionId: string;
  resolvedItemId: string;
  supersededItemId: string;
  appliedKnowledgeId: string;
  contradictedKnowledgeId: string;
  reviewPath: string;
  reviewKnowledgeId: string;
}
export interface StatementTotals {
  executions: number;
  vmSteps?: number;
  rows: number;
  aggregatedRows: number;
  bytes: number;
  ms: number;
}
export interface CallCase {
  name: string;
  statements: number;
  vmSteps?: number;
  rows: number;
  aggregatedRows: number;
  bytes: number;
  ms: number;
}
export declare const CALL_SAMPLE: number;
export declare const CALL_STATEMENTS: Record<string, string>;
export declare function callSample<Sample>(measured: readonly Sample[]): Sample;
export declare function prepareFinalizeReferences(
  store: {
    finalizeSession(input: FinalizeSessionInput): unknown;
    recordKnowledge(input: unknown): unknown;
    pendingOutstandingItemsForSessions(sessionIds: readonly string[]): Array<{ id: string; text: string }>;
  },
  root: string,
  index: number,
): FinalizeReferences;
export declare function reviewDataState(
  database: DatabaseSync,
  references: FinalizeReferences,
  result: { knowledgeToReview?: ReadonlyArray<{ id: string }> },
): string[];
export declare function finalizeInput(
  root: string,
  index: number,
  refs: FinalizeReferences,
  now?: number,
): FinalizeSessionInput & { workSummary: NonNullable<FinalizeSessionInput["workSummary"]> };
export declare function snapshotStatements<Totals extends StatementTotals>(
  bySql: ReadonlyMap<string, Totals>,
): Map<string, Totals>;
export declare function statementsSince<Totals extends StatementTotals>(
  later: ReadonlyMap<string, Totals>,
  earlier: ReadonlyMap<string, Totals>,
): Map<string, Totals>;
export declare function splitCall(
  bySql: ReadonlyMap<string, StatementTotals>,
  listed?: Record<string, string>,
): { cases: CallCase[]; missing: string[] };
