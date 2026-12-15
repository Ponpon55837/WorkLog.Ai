import type { BaselineCase, RetiredCase, WorkClock, WorkValues } from "./work-gates.mjs";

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
export declare function advanceDataRevision(file: string): void;
export declare function seedRandomUuids(seed?: number): () => void;
export declare function fixtureRoot(prefix: string, length?: number): { directory: string; root: string };
export declare function measureWork<Run>(options: {
  cases: Record<string, Run>;
  only?: string;
  measure: (name: string, run: Run) => Promise<WorkValues>;
}): Promise<{ measured: Record<string, WorkValues>; uncounted: string[] }>;
interface CaseWorkOptions {
  run: () => unknown;
  before?: () => void;
  probe: (run: () => unknown) => Promise<{
    value: unknown;
    totals: { executions: number; rows: number; bytes: number; vmSteps?: number; changes: number; writers: unknown[] };
  }>;
  // Method syntax: the store's setter takes its own budget type, which has `units`.
  setAppliesToBudgetProbe(budgets: Array<{ units: number }> | undefined): void;
  clearAppliesToCaches: () => void;
  advance: () => void;
  placeholders?: Array<[string, string]>;
}
export declare function measureCaseWork(
  options: CaseWorkOptions,
  renew?: () => void,
): Promise<WorkValues & { result: string }>;
export declare function measureColdPair(
  options: CaseWorkOptions & { renew: () => void },
): Promise<{ advanced: WorkValues & { result: string }; renewed: WorkValues & { result: string } }>;
export declare function coldDifferences(
  name: string,
  pair: { advanced: WorkValues & { result: string }; renewed: WorkValues & { result: string } },
  clock: WorkClock,
): string[];
