export interface Projection {
  ids: string[];
  facts?: Record<string, number>;
  groups?: string[];
  sections?: string[];
  omittedCounts?: Record<string, number>;
}
export declare const CLASSES: string[];
export declare const FORBIDDEN_CLASSES: string[];
export declare function classify(input: {
  base: Projection;
  branch: Projection;
  truth?: Projection;
  compare?: "set" | "sequence";
}): Record<string, number>;
export interface LedgerEntry {
  allowed?: string[];
  issue?: string;
  why?: string;
  exact?: Record<string, Record<string, number>>;
  before?: Record<string, Record<string, number>>;
  pending?: boolean;
  phase?: number;
}
export declare function judge(input: {
  counts: Record<string, number>;
  entry?: LedgerEntry;
  tier?: string;
  real?: boolean;
}): { forbidden: number; problems: string[]; ok: boolean };
