export interface ScaleCase {
  name: string;
  p90Ms: number;
  medianMs?: number;
  rows: number;
  bytes: number;
  statements?: number;
  vmSteps?: number;
  analyzed?: { statements?: number; vmSteps?: number; rows: number; bytes: number };
}
export interface ScaleReport {
  tiers?: string[];
  results: Record<
    string,
    { cases: ScaleCase[]; finalize?: { p90Ms: number; medianMs?: number; rows?: number; vmSteps?: number } }
  >;
  knownViolationsReported?: Array<{ name: string; gate: string; detail: string }>;
  exempted?: Array<{ name: string; gate: string; detail: string }>;
  failures?: string[];
}
export function workRegression(
  was: { statements?: number; vmSteps?: number; rows?: number },
  now: { statements?: number; vmSteps?: number; rows?: number },
): string | undefined;
export function recordCeilings(
  report: ScaleReport,
  knownViolations: Record<string, Array<Record<string, unknown> & { gate: string }>>,
  options?: { reason?: string; issue?: string },
): { knownViolations: Record<string, Array<Record<string, unknown> & { gate: string }>>; refusals: string[] };
export function parseReport(text: string): ScaleReport;
export function compareReports(
  before: ScaleReport,
  after: ScaleReport,
  options?: { knownViolations?: Record<string, Array<{ gate: string; phase: number }>>; phase?: number },
): {
  rows: unknown[];
  tiers: string[];
  problems: string[];
  moved: { fixed: string[]; exempted: string[]; added: string[] };
};
