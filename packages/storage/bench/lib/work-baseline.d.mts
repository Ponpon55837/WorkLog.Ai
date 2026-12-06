import type { BaselineCase, RetiredCase, StatState, WorkClock, WorkValues } from "./work-gates.mjs";

export interface WorkBaseline {
  fixture: { bench: string; sessions: number };
  measuredWith: { node: string; sqlite: string };
  cases: Record<string, BaselineCase>;
  retired?: RetiredCase[];
}
export declare function updateBaseline(
  baseline: WorkBaseline,
  measured: Record<string, WorkValues>,
  options: { reason?: string; issue?: string; retire?: string[]; renamedTo?: string; clock: WorkClock },
): { refusals: string[]; baseline?: WorkBaseline };
export declare function seedRandomUuids(seed?: number): () => void;
export declare function fixtureRoot(prefix: string, length?: number): { directory: string; root: string };
export declare function measureWorkInStates<Run>(options: {
  cases: Record<string, Run>;
  only?: string;
  enterState: (state: StatState) => void;
  measure: (name: string, run: Run) => Promise<WorkValues>;
}): Promise<{ measured: Record<string, WorkValues>; uncounted: string[] }>;
export declare function measureCaseWork(options: {
  run: () => unknown;
  before?: () => void;
  probe: (run: () => unknown) => Promise<{
    totals: { executions: number; rows: number; bytes: number; vmSteps?: number; changes: number; writers: unknown[] };
  }>;
  // Method syntax: the store's setter takes its own budget type, which has `units`.
  setAppliesToBudgetProbe(budgets: Array<{ units: number }> | undefined): void;
  clearAppliesToCaches: () => void;
}): Promise<WorkValues>;
