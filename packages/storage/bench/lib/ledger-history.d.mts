import type { LedgerFile } from "./work-gates.mjs";
import type { Sequences } from "./ledger.mjs";

export declare function git(repo: string, args: string[]): string;
export declare function isGitTimeout(error: unknown): boolean;
export declare function isShallow(repo: string): boolean;
export interface FileHistory {
  commits: Array<{ commit: string; parents: string[] }>;
  idOf(spec: string): string | null;
  idAt(commit: string): string | null;
  file(id: string | null): unknown;
  format(id: string | null): "unreadable" | "legacy" | "ledger" | "absent";
}
export declare function fileHistory(repo: string, layout: LedgerFile, tips: string[], extra?: string[]): FileHistory;
export declare function ledgerVersions(
  history: FileHistory,
  layout: LedgerFile,
): Map<string, { label: string; sequences: Sequences }>;
export declare function ledgerConflicts(repo: string, layout: LedgerFile, headFile: unknown): Set<string>;
export declare function historyProblem(repo: string): string | undefined;
