import type { ProjectIdSkippedResult, WorkReportPeriod } from "./index.js";
import type { Page } from "./query-contract.js";

export const ATTENTION_KINDS = [
  "synthesis",
  "backfill",
  "decision",
  "knowledge",
  "knowledge_page",
  "outstanding",
  "metadata",
] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];
export type AttentionReason =
  "failed" | "pending" | "processing" | "review" | "forked" | "stale" | "requested" | "new_data" | "open" | "missing";

export interface AttentionQuery {
  projectId?: string;
  kind?: AttentionKind;
  view?: "visible" | "suppressed";
  /** `completeness.nextCursor` of the page before. */
  cursor?: string;
  limit?: number;
}

export interface AttentionItem {
  id: string;
  kind: AttentionKind;
  sourceId: string;
  projectId?: string;
  projectName?: string;
  title: string;
  /** Of a decision, the Session it was made in. */
  sessionId?: string;
  reason: AttentionReason;
  count?: number;
  updatedAt: string;
  sourceRevision: string;
  /** Records waiting for a page or a Knowledge item that nobody can tell are about it; they never bring a hidden reminder back. */
  undetermined?: number;
  /** Of a Knowledge item in doubt that is also on an undecided fork, which has a reminder of its own. */
  forked?: true;
  preference?: AttentionPreference;
  target: {
    kind: AttentionKind;
    sourceId: string;
    projectId?: string;
    period?: WorkReportPeriod;
    from?: string;
    to?: string;
    slug?: string;
    /** Of a fork: up to 3 of the active items that replaced `sourceId`; `count` counts them all. */
    knowledgeIds?: string[];
  };
}

export interface AttentionGroup {
  kind: AttentionKind;
  /** `pending`: what is stored may lack some; `failed`: could not be read, and none of it is listed. */
  state: "complete" | "pending" | "failed";
  /** How many the list has of the kind, on a first page; none of a kind that failed. */
  total?: number;
}

/** A page can list nothing and still have a next one: the rows it examined were all put away. */
export interface AttentionPage extends Page<AttentionItem> {
  groups: AttentionGroup[];
  /**
   * On a first page: how many the list has, which is what waits, is not put away and is stored. `groups` says of which
   * kinds some may be missing.
   */
  total?: number;
  /** How many are put away, as `total`. */
  suppressedCount?: number;
}

export type AttentionResult =
  ({ outcome: "attention" } & AttentionPage) | { outcome: "invalid_cursor"; reason: string } | ProjectIdSkippedResult;

export interface AttentionPreference {
  revision: number;
  state: "visible" | "hidden" | "snoozed";
  snoozedUntil?: string;
}
export interface UpdateAttentionPreference {
  projectId: string;
  kind: AttentionKind;
  sourceId: string;
  sourceRevision: string;
  expectedRevision: number;
  action: "snooze" | "hide" | "restore";
}
export type AttentionPreferenceResult =
  { outcome: "attention_preference"; preference: AttentionPreference } | ProjectIdSkippedResult;
