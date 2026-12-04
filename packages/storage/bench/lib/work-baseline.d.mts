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
export declare function seedRandomUuids(seed?: number): () => void;
