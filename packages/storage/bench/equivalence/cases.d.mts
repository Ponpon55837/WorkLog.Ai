import type { Projection } from "./classify.mjs";

export interface EquivalenceCase {
  name: string;
  sincePhase: number;
  compare: "set" | "sequence";
  base: (store: unknown, input: unknown) => Projection;
  branch: (store: unknown, input: unknown) => Projection;
}
export declare const CASES: EquivalenceCase[];
