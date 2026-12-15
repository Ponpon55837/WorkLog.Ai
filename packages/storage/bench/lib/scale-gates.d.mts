import type { KnownViolations, Tolerance } from "./work-gates.mjs";

export interface ScaleCase {
  name: string;
  budget?: string;
  statements: number;
  vmSteps?: number;
  rows: number;
  aggregatedRows: number;
  bytes?: number;
  items?: number;
  budgetRows?: number;
}
export interface ScaleTierResult {
  cases: ScaleCase[];
  finalize: { rows: number; vmSteps?: number };
}
export interface ScaleVerdict {
  name: string;
  gate: "budget" | "growth" | "rows" | "aggregated" | "write";
  tier: string;
  outcome: "pass" | "fail" | "known" | "exempt" | "not-applied";
  rule: string;
  detail?: string;
}
export declare const ROW_GROWTH_FACTOR: number;
export declare const ROW_GROWTH_SLACK: number;
export declare const GATE_MEASURES: Record<string, string[]>;
export declare const RULES: Record<string, string>;
export declare const WRITE_CASE: string;
export { JOB_TIERS } from "./work-gates.mjs";
export declare function owedTiers(job: string | undefined, tiers: string[]): string[];
export declare function jobCaseProblems(job: string | undefined, caseFilter: string | undefined): string[];
export declare function jobTierProblems(job: string | undefined, tiers: string[]): string[];
export declare function caseSetProblems(
  tier: string,
  measured: Array<{ name: string; budget?: string }>,
  expected: Array<{ name: string; budget?: string }>,
): string[];
export declare function comparedTiers(tiers: string[]): string[];
export declare function requiredScaleItems(cases: Array<{ name: string; budget?: string }>, tiers: string[]): string[];
export declare function passedScaleItems(
  verdicts: Array<Pick<ScaleVerdict, "name" | "gate" | "tier" | "outcome">>,
): Set<string>;
export declare function acceptanceProblems(
  owed: string[],
  verdicts: Array<Pick<ScaleVerdict, "name" | "gate" | "tier" | "outcome">>,
): string[];
export declare function evaluateScale(
  results: Record<string, ScaleTierResult>,
  tiers: string[],
  options: { known: KnownViolations; budgetViolation: (entry: ScaleCase) => unknown; tolerance?: Tolerance },
): {
  failures: string[];
  reported: Array<{ name: string; gate: string; tier: string; detail: string }>;
  verdicts: ScaleVerdict[];
  exempted: Array<{ name: string; gate: string; tier: string; detail: string }>;
};
