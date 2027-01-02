import type { AnswerId, AnswerLabel } from "./agent-answer.js";
import type { RecordedVerification, ReportVerificationStatus, SessionSource } from "./index.js";
import type { Completeness, Page } from "./query-contract.js";
import type { Unreadable } from "./stored-cell.js";

export interface FileHistoryQuery {
  projectRoot: string;
  /** 1–3 repository-relative paths, matched like recorded changed files (separators ignored). */
  paths: string[];
  /**
   * `key` (the default) ignores letter case and Unicode composition, and falls back to the path without a `:line` or
   * `#L` suffix or a leading project name when the path as written has no record; `exact` compares the spelling only.
   */
  match?: "key" | "exact";
  /** How many of the newest Sessions to return per path (default 5, at most 10). */
  limit?: number;
  /** A `nextCursor` of one path, or a `renamedFrom.cursor`, with that one path: returns that path's next page alone. */
  cursor?: string;
}

/**
 * What a listed Session renamed into the path asked about, from its own rename list: the paths it came from, with
 * `uncertain` when more than one source is possible; `omitted` when the list is too long to read or to give, or holds a
 * path no read takes. With the one certain source, `cursor` reads on in that path's list after the renaming Session:
 * the earlier records of the file, without what a later file of the same name left.
 */
export type FileRenameHint = { previousPaths: string[]; uncertain: boolean; cursor?: string } | { omitted: true };

/** The path asked for and, when the answer is about another one, that path; one cut to its width is marked. */
type AnsweredPath = { path: string } & AnswerLabel<"path" | "resolved">;

export interface FileHistorySessionDigest
  extends AnswerId<"id">, RecordedVerification, Unreadable<"workSummary" | "verification"> {
  completedAt: string;
  title: string;
  checkout: SessionSource;
  decisions?: string[];
  decisionsOmitted?: number;
  pendingItems?: Array<AnswerId<"id"> & { text: string }>;
  pendingItemsOmitted?: number;
  renamedFrom?: FileRenameHint;
  truncated?: true;
}

export interface FileHistoryTotals {
  sessions: number;
  firstAt?: string;
  lastAt?: string;
  verification: Partial<Record<ReportVerificationStatus, number>>;
  withDecisions: number;
  /** Sessions counted in `sessions`, but not in `withDecisions` or `verification`, as nobody can read it there. */
  unreadableSessions?: { workSummary?: number; verification?: number };
  pendingItems: number;
  /** Sessions that recorded more than 20 changed files (broad changes such as renames or formatting). */
  broadChanges: number;
}

export interface FileHistoryEntry extends AnsweredPath {
  totals: FileHistoryTotals;
  /**
   * How the records spell this path's key, the most used first, at most 5: when they and, in `exact`, the asked
   * spelling are more than one. An `exact` answer counts the asked spelling alone.
   */
  spellings?: Array<{ path: string; sessions: number }>;
  /** There are spellings the list does not show. */
  moreSpellings?: true;
  /** The newest Sessions, newest first; `completeness.nextCursor` reads the older ones (keyset on completion, `walk_seq`). */
  recent: Page<FileHistorySessionDigest>;
  attention: FileHistorySessionDigest[];
  omitted: {
    older: number;
    attention: number;
  };
}

export interface FileHistoryResult {
  outcome: "file_history";
  project: { id: string; name: string } & AnswerLabel<"name">;
  relation: "changed_files";
  files: FileHistoryEntry[];
  knowledge: Array<AnswerId<"id"> & { type: "knowledge"; title: string; forked?: true }>;
  knowledgeOmitted?: number;
  /** Partial when the appliesTo scan left records unread; pending when the path tables may not hold every change. */
  completeness: Completeness;
  budgetTrimmed?: true;
  readWith: "work_get_session";
  readArguments: { view: "handoff" };
}

/** A cursor call: the next page of one path's Sessions and nothing else. */
export interface FileHistoryPageResult extends Page<FileHistorySessionDigest>, AnsweredPath {
  outcome: "file_history_page";
  budgetTrimmed?: true;
}

/** Paths that name no file: a folder, or a pattern. Nothing is told of any path, so none of them reads as "0 Sessions". */
export interface FileHistoryNotAFileResult {
  outcome: "not_a_file";
  reason: "folder_or_pattern";
  paths: string[];
  /** Present while the path tables may not hold every change. */
  completeness?: Completeness;
}

export type FileHistoryQueryResult =
  FileHistoryResult | FileHistoryPageResult | FileHistoryNotAFileResult | { outcome: "invalid_cursor"; reason: string };
