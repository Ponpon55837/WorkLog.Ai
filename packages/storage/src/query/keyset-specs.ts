import { KEYSET_CURSOR_SHAPES } from "@work-intelligence/core";
import { KNOWLEDGE_ITEMS_PAGE_LIMIT, SESSION_DIGESTS_PAGE_LIMIT } from "@work-intelligence/schema";
import type { KeysetSpec } from "./keyset.js";

/**
 * Sort orders of the Session, Knowledge, outstanding-item and link lists (the other lists define theirs next to their
 * reader). Every key ends in `walk_seq`, the database's revision counter at the row's insert here: assigned by trigger,
 * refused when given or changed, never exported, unique per table. See `KeysetClass` for what each class promises.
 */

export interface SessionKeyRow {
  readonly completed_at: string;
  readonly walk_seq: number;
}

export interface KnowledgeKeyRow {
  readonly updated_at: string;
  readonly walk_seq: number;
}

export interface WalkKeyRow {
  readonly walk_seq: number;
}

/**
 * Display order, newest completion first: `completed_at` is rewritten when an open record completes in place. The
 * largest page is the Agent's (L, `SESSION_DIGESTS_PAGE_LIMIT`); the Web's cursor reads bound their own `limit`.
 */
export const SESSIONS_BY_COMPLETED: KeysetSpec<SessionKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.sessionsList,
  class: "display",
  columns: [
    { sql: "s.completed_at", direction: "desc", kind: "timestamp", read: (row) => row.completed_at },
    { sql: "s.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: 50,
  maxLimit: SESSION_DIGESTS_PAGE_LIMIT,
};

/** A row of a list that is computed from a thread's members: one member, and for owed things the thing's place in it. */
export interface ThreadKeyRow extends SessionKeyRow {
  readonly sub: number;
}

/**
 * The thread list walks every Session newest completion first and gives a thread at its newest member, so its key is
 * that of `SESSIONS_BY_COMPLETED`; its page is read by `readThreads`, which keeps the request's meter.
 */
export const THREADS_BY_LATEST: KeysetSpec<SessionKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.threadsList,
  class: "display",
  columns: [
    { sql: "s.completed_at", direction: "desc", kind: "timestamp", read: (row) => row.completed_at },
    { sql: "s.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: 20,
  maxLimit: 100,
};

/** What a thread still owes, newest member first, then the thing's place within it. */
export const THREAD_OWED_BY_MEMBER: KeysetSpec<ThreadKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.threadOwed,
  class: "display",
  columns: [
    { sql: "completed_at", direction: "desc", kind: "timestamp", read: (row) => row.completed_at },
    { sql: "walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
    { sql: "sub", direction: "asc", kind: "integer", read: (row) => row.sub },
  ],
  defaultLimit: 20,
  maxLimit: 100,
};

/** The members a thread folds between two shown ones, oldest completion first, as the timeline of the thread reads. */
export const THREAD_SEGMENT_BY_COMPLETED: KeysetSpec<SessionKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.threadSegment,
  class: "display",
  columns: [
    { sql: "completed_at", direction: "asc", kind: "timestamp", read: (row) => row.completed_at },
    { sql: "walk_seq", direction: "asc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: 20,
  maxLimit: 100,
};

/** Walk order of Sessions, newest arrival first. */
export const SESSIONS_BY_WALK: KeysetSpec<WalkKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.sessionsWalk,
  class: "walk",
  columns: [{ sql: "s.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq }],
  defaultLimit: 100,
  maxLimit: 500,
};

/**
 * The Agent's Knowledge list. Display order, newest edit first; `updated_at` moves on every edit. The largest page is
 * the Agent's (L, `KNOWLEDGE_ITEMS_PAGE_LIMIT`).
 */
export const KNOWLEDGE_BY_UPDATED: KeysetSpec<KnowledgeKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.knowledgeList,
  class: "display",
  columns: [
    { sql: "k.updated_at", direction: "desc", kind: "timestamp", read: (row) => row.updated_at },
    { sql: "k.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: 50,
  maxLimit: KNOWLEDGE_ITEMS_PAGE_LIMIT,
};

/** @internal test-only until the Knowledge cursor variant (P1-7). Walk order, newest arrival first. */
export const KNOWLEDGE_BY_WALK: KeysetSpec<WalkKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.knowledgeWalk,
  class: "walk",
  columns: [{ sql: "k.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq }],
  defaultLimit: 50,
  maxLimit: 100,
};

export interface OutstandingKeyRow extends WalkKeyRow {
  readonly source_session_completed_at: string;
  readonly session_walk_seq: number;
  readonly position: number;
}

/** Display order of outstanding items: their Sessions newest completion first, then their place in the Session. */
export const OUTSTANDING_BY_SESSION: KeysetSpec<OutstandingKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.outstandingList,
  class: "display",
  columns: [
    { sql: "o.completed_at", direction: "desc", kind: "timestamp", read: (row) => row.source_session_completed_at },
    { sql: "o.walk_seq", direction: "desc", kind: "integer", read: (row) => row.session_walk_seq },
    { sql: "i.position", direction: "asc", kind: "integer", read: (row) => row.position },
    { sql: "i.walk_seq", direction: "asc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: 20,
  maxLimit: 100,
};

/** Walk order of outstanding items, oldest arrival first. */
export const OUTSTANDING_BY_WALK: KeysetSpec<WalkKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.outstandingIds,
  class: "walk",
  columns: [{ sql: "i.walk_seq", direction: "asc", kind: "integer", read: (row) => row.walk_seq }],
  defaultLimit: 5_000,
  maxLimit: 5_000,
};

/**
 * Walk order of one Session's links (linking again revives the same row and keeps its position). Rows from before 1.8
 * are in recorded creation order; rows added from 1.8 on are in arrival order on this computer.
 */
export const SESSION_LINKS_BY_WALK: KeysetSpec<WalkKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.sessionLinks,
  class: "walk",
  columns: [{ sql: "l.walk_seq", direction: "asc", kind: "integer", read: (row) => row.walk_seq }],
  defaultLimit: 50,
  maxLimit: 100,
};
