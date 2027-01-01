import type { ProjectIdSkippedResult, WorkReportPeriod } from "./index.js";
import type { Unreadable } from "./stored-cell.js";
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

/** Kinds whose reminders are single records: those of one reason in one project are listed as one row. */
const GROUPED_ATTENTION_KINDS = ["decision", "knowledge", "knowledge_page"] as const satisfies readonly AttentionKind[];
export type GroupedAttentionKind = (typeof GROUPED_ATTENTION_KINDS)[number];

/** How many members a group row holds. */
export const ATTENTION_GROUP_PREVIEW = 3;

/** The most rows one answer lists: it only refuses what no reader means. */
export const ATTENTION_ROW_LIMIT = 10_000;

export interface AttentionQuery {
  projectId?: string;
  kind?: AttentionKind;
  view?: "visible" | "suppressed";
  /**
   * The first so many rows of the list as one snapshot has it: 1 to `ATTENTION_ROW_LIMIT`, and 50 for a request that
   * names no `cursor` or `limit` either. It goes with neither.
   */
  rows?: number;
  /** `completeness.nextCursor` of the page before. */
  cursor?: string;
  /** The rows of one page, which can end before it is full. */
  limit?: number;
  /**
   * The one reminder about this record of `projectId` and `kind`, which both have to be named; none when it is put away
   * or nothing waits. It goes with nothing else, and the answer has no totals.
   */
  sourceId?: string;
}

/** How many, never 0. `pending`: some or none, which cannot be counted while what tells is being built. */
export type UndeterminedCount = number | "pending";

export interface AttentionItem extends Unreadable<"sourceSessionIds"> {
  id: string;
  kind: AttentionKind;
  sourceId: string;
  projectId?: string;
  projectName?: string;
  title: string;
  /** Of a decision, the Session it was made in. */
  sessionId?: string;
  reason: AttentionReason;
  /** Left out where nobody can read the list it counts, which `unreadable` then names. */
  count?: number;
  updatedAt: string;
  sourceRevision: string;
  /** Records waiting for it that nobody can tell are about it; they never bring a hidden reminder back. */
  undetermined?: UndeterminedCount;
  /** Of a Knowledge item in doubt that is also on an undecided fork, which has a reminder of its own. */
  forked?: true;
  /** Of a Knowledge item that waits because its source Session is voided, and not because a Session contradicted it. */
  sourceVoided?: true;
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

/**
 * Two or more reminders of one kind, reason and project, at the place of the newest. A list of one project and one kind,
 * and the suppressed view, hold none.
 */
export interface AttentionItemGroup {
  /** `kind:reason:projectId`. */
  id: string;
  kind: GroupedAttentionKind;
  reason: AttentionReason;
  projectId: string;
  /** All that wait and are not put away. */
  count: number;
  /** Of the newest member. */
  updatedAt: string;
  /** The first `ATTENTION_GROUP_PREVIEW` members, in the order of the list. */
  preview: AttentionItem[];
}

export type AttentionEntry = AttentionItem | AttentionItemGroup;

export interface AttentionGroup {
  kind: AttentionKind;
  /** `pending`: what is stored may lack some; `failed`: could not be read, and none of it is listed. */
  state: "complete" | "pending" | "failed";
  /** How many the list has of the kind, on a first page; none of a kind that failed. */
  total?: number;
}

/** A page can list nothing and still have a next one: the rows it examined were all put away. */
export interface AttentionPage extends Page<AttentionEntry> {
  groups: AttentionGroup[];
  /**
   * On a first page: how many reminders the list has, each member of a group one, which is what waits, is not put away
   * and is stored. `groups` says of which kinds some may be missing.
   */
  total?: number;
  /** How many are put away, as `total`. */
  suppressedCount?: number;
}

export type AttentionCursorRefusal = {
  outcome: "invalid_cursor";
  /** `data_changed`: something was written since the first page, so the list is read again from there. */
  reason: "malformed" | "other_query" | "other_version" | "other_database" | "data_changed";
};
export type AttentionResult =
  ({ outcome: "attention" } & AttentionPage) | AttentionCursorRefusal | ProjectIdSkippedResult;

export interface AttentionPreference {
  revision: number;
  state: "visible" | "hidden" | "snoozed";
  snoozedUntil?: string;
}

/** A record whose reminder is put away now. */
export interface PutAwayRecord extends Pick<AttentionPreference, "snoozedUntil"> {
  id: string;
  state: Exclude<AttentionPreference["state"], "visible">;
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

export const isGroupedAttentionKind = (kind: AttentionKind): kind is GroupedAttentionKind =>
  (GROUPED_ATTENTION_KINDS as readonly AttentionKind[]).includes(kind);

export const isAttentionItemGroup = (entry: AttentionEntry): entry is AttentionItemGroup => "preview" in entry;
