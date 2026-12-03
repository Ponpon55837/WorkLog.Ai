import { KEYSET_CURSOR_SHAPES } from "@work-intelligence/core";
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

/** @internal test-only until the Knowledge cursor variant (P1-7). */
export interface KnowledgeKeyRow {
  readonly updated_at: string;
  readonly walk_seq: number;
}

export interface WalkKeyRow {
  readonly walk_seq: number;
}

/** Display order, newest completion first: `completed_at` is rewritten when an open record completes in place. */
export const SESSIONS_BY_COMPLETED: KeysetSpec<SessionKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.sessionsList,
  class: "display",
  columns: [
    { sql: "s.completed_at", direction: "desc", kind: "timestamp", read: (row) => row.completed_at },
    { sql: "s.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: 50,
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

/** @internal test-only until the Knowledge cursor variant (P1-7). Display order; `updated_at` moves on every edit. */
export const KNOWLEDGE_BY_UPDATED: KeysetSpec<KnowledgeKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.knowledgeList,
  class: "display",
  columns: [
    { sql: "k.updated_at", direction: "desc", kind: "timestamp", read: (row) => row.updated_at },
    { sql: "k.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: 50,
  maxLimit: 100,
};

/** @internal test-only until the Knowledge cursor variant (P1-7). Walk order, newest arrival first. */
export const KNOWLEDGE_BY_WALK: KeysetSpec<WalkKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.knowledgeWalk,
  class: "walk",
  columns: [{ sql: "k.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq }],
  defaultLimit: 50,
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
