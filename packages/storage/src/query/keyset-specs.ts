import type { KeysetSpec } from "./keyset.js";

/**
 * Sort orders of the keyset lists, in two groups.
 *
 * Display specs order by a column a write can change: `knowledge-service.ts` sets `knowledge.updated_at` on edit, archive,
 * supersede and a reversed confirmation, and `session-record-service.ts` rewrites `sessions.completed_at` when an open
 * record completes in place. A row whose key changes during a walk jumps across the cursor, so a walk in a display order can
 * lose a row (moved above the cursor) or repeat one (moved below it). That is fine for a page a person looks at.
 *
 * Walk specs order by columns no write ever changes (a row's creation time and its ID). Every exhaustive walk (Agent review,
 * select-all, cleanup, an export of IDs) uses one of these. `tests/storage/keyset-walk-keys.test.ts` fails when any
 * statement under `packages/storage/src` updates a column listed in WALK_KEY_COLUMNS.
 */
/** @internal test-only: the walk-key ratchet reads it. */
export const WALK_KEY_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  sessions: ["created_at", "id"],
  knowledge: ["created_at", "id"],
  outstanding_items: ["id"],
  knowledge_audit: ["occurred_at", "sequence", "id"],
  knowledge_feedback: ["occurred_at", "id"],
  session_links: ["walk_seq"],
};

export interface SessionKeyRow {
  readonly completed_at: string;
  readonly created_at: string;
  readonly id: string;
}

/** @internal test-only until the Knowledge cursor variant (P1-7). */
export interface KnowledgeKeyRow {
  readonly updated_at: string;
  readonly created_at: string;
  readonly id: string;
}

/** The ID of an outstanding item. */
export interface OutstandingKeyRow {
  readonly id: string;
}

/**
 * Display order, newest completion first. Not for exhaustive walks:
 * `completed_at` is rewritten on completion.
 */
export const SESSIONS_BY_COMPLETED: KeysetSpec<SessionKeyRow> = {
  name: "sessions.list",
  version: 1,
  columns: [
    { sql: "s.completed_at", direction: "desc", kind: "timestamp", read: (row) => row.completed_at },
    { sql: "s.id", direction: "desc", kind: "id", read: (row) => row.id },
  ],
  defaultLimit: 50,
  maxLimit: 100,
};

/** Walk order of Sessions: creation time never changes, so a row cannot move across the cursor. */
export const SESSIONS_BY_CREATED: KeysetSpec<SessionKeyRow> = {
  name: "sessions.walk",
  version: 1,
  columns: [
    { sql: "s.created_at", direction: "desc", kind: "timestamp", read: (row) => row.created_at },
    { sql: "s.id", direction: "desc", kind: "id", read: (row) => row.id },
  ],
  defaultLimit: 100,
  maxLimit: 500,
};

/** @internal test-only until the Knowledge cursor variant (P1-7). Display order; `updated_at` moves on every edit. */
export const KNOWLEDGE_BY_UPDATED: KeysetSpec<KnowledgeKeyRow> = {
  name: "knowledge.list",
  version: 1,
  columns: [
    { sql: "k.updated_at", direction: "desc", kind: "timestamp", read: (row) => row.updated_at },
    { sql: "k.id", direction: "desc", kind: "id", read: (row) => row.id },
  ],
  defaultLimit: 50,
  maxLimit: 100,
};

/** @internal test-only until the Knowledge cursor variant (P1-7). Walk order. */
export const KNOWLEDGE_BY_CREATED: KeysetSpec<KnowledgeKeyRow> = {
  name: "knowledge.walk",
  version: 1,
  columns: [
    { sql: "k.created_at", direction: "desc", kind: "timestamp", read: (row) => row.created_at },
    { sql: "k.id", direction: "desc", kind: "id", read: (row) => row.id },
  ],
  defaultLimit: 50,
  maxLimit: 100,
};

/** Walk order of outstanding items: the primary key. */
export const OUTSTANDING_BY_ID: KeysetSpec<OutstandingKeyRow> = {
  name: "outstanding.ids",
  version: 1,
  columns: [{ sql: "i.id", direction: "asc", kind: "id", read: (row) => row.id }],
  defaultLimit: 5_000,
  maxLimit: 5_000,
};

export interface SessionLinkKeyRow {
  readonly walk_seq: number;
}

/**
 * Walk order of one Session's links: `walk_seq`, assigned by the database at insert and never changed (migration 54;
 * linking again revives the same row and keeps its position), unique across the table, so a link that stays live is
 * listed once however its other columns change during the walk.
 */
export const SESSION_LINKS_BY_WALK: KeysetSpec<SessionLinkKeyRow> = {
  name: "session.links",
  version: 2,
  columns: [{ sql: "l.walk_seq", direction: "asc", kind: "integer", read: (row) => row.walk_seq }],
  defaultLimit: 50,
  maxLimit: 100,
};
