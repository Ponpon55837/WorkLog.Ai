export declare const GATE_STATES: Readonly<{
  green: "green";
  pending: "pending";
  notGreen: "not-green";
  noRun: "no-run";
  queryFailed: "query-failed";
}>;
export interface GateResult {
  state: (typeof GATE_STATES)[keyof typeof GATE_STATES];
  runId: number | null;
}
export declare function selectCiRun(response: unknown, target: { sha: string; repo: string }): GateResult;
export declare function selectCiRunFromText(text: string, target: { sha: string; repo: string }): GateResult;
