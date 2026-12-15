import type { Ledger, WorkClock, WorkValues } from "./work-gates.mjs";

export declare function readBaseline(path: string): Ledger;
export declare function engine(): { node: string; sqlite: string | undefined };
export declare const FIXTURE_NOW: string;
export declare function pinClock(startIso?: string, options?: { logical?: boolean }): (ms: number) => void;
export declare function checkAgainstLedger(
  ledger: Ledger,
  measured: Record<string, WorkValues & { result?: string }>,
  options: { clock: WorkClock; fixture?: { fixture: string; sessions: number }; only?: string },
): string[];
export declare function planLedgerUpdate(options: {
  args: string[];
  repo: string;
  ledger: Ledger;
  measured: Record<string, WorkValues>;
  clock: WorkClock;
  fixture: { fixture: string; sessions: number };
}): { refusals: string[]; ledger?: Ledger };
export declare function writeLedger(path: string, ledger: Ledger): void;
export declare function describeWork(measured: Record<string, WorkValues>, ledger?: Ledger): string[];
export declare function printWork(measured: Record<string, WorkValues>, ledger?: Ledger): void;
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
  tolerance?: Record<string, { factor: number; cap: number; slack: number }>,
): string[];
