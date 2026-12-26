import type { PageInfo, ProjectIdSkippedResult, WorkReportPeriod } from "./index.js";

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
  page?: number;
  pageSize?: number;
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

export interface AttentionCoverage {
  kind: AttentionKind;
  state: "complete" | "partial" | "failed";
  /** Exact matching total, or null when only a bounded sample was examined. */
  total: number | null;
  examined: number;
  available: number;
}

export interface AttentionList {
  outcome: "attention";
  items: AttentionItem[];
  groups: AttentionCoverage[];
  /** Lower bound when total is null; never means everything has been checked. */
  minimumTotal: number;
  total: number | null;
  pageInfo: PageInfo;
  suppressedCount: number;
}

export type AttentionResult = AttentionList | ProjectIdSkippedResult;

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
