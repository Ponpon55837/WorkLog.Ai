import type { DatabaseSync } from "node:sqlite";
import {
  KEYSET_CURSOR_SHAPES,
  type Completeness,
  type KnowledgeAuditRecord,
  type KnowledgeFeedbackKind,
  type KnowledgeFeedbackRecord,
} from "@work-intelligence/core";
import { readDatabaseId, runKeyset, type KeysetScope, type KeysetSpec } from "./query/keyset.js";
import { LIVE_FEEDBACK_SQL } from "./query/validity.js";
import { toKnowledgeAudit, type KnowledgeAuditRow } from "./session-record-codecs.js";

const HISTORY_PAGE_DEFAULT = 100;
const HISTORY_PAGE_MAX = 200;

type AuditKeyRow = KnowledgeAuditRow & { sequence: number; walk_seq: number };

interface FeedbackRow {
  id: string;
  kind: KnowledgeFeedbackKind;
  session_id: string | null;
  session_title: string | null;
  occurred_at: string;
  walk_seq: number;
}

/**
 * Audit rows of one Knowledge, newest first: a display list by the exported time and `sequence` (the steps of one
 * millisecond; 0 for a row from a format-1 import), with `walk_seq` breaking what is left.
 */
const KNOWLEDGE_AUDIT_BY_OCCURRED: KeysetSpec<AuditKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.auditHistory,
  class: "display",
  columns: [
    { sql: "a.occurred_at", direction: "desc", kind: "timestamp", read: (row) => row.occurred_at },
    { sql: "a.sequence", direction: "desc", kind: "integer", read: (row) => row.sequence },
    { sql: "a.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: HISTORY_PAGE_DEFAULT,
  maxLimit: HISTORY_PAGE_MAX,
};

/**
 * Live confirmations and contradictions of one Knowledge, newest first. The live filter is part of the keyset query, so
 * a page is never short; a withdrawn row keeps its keys and only leaves the list.
 */
const KNOWLEDGE_FEEDBACK_BY_OCCURRED: KeysetSpec<FeedbackRow> = {
  ...KEYSET_CURSOR_SHAPES.feedbackHistory,
  class: "display",
  columns: [
    { sql: "f.occurred_at", direction: "desc", kind: "timestamp", read: (row) => row.occurred_at },
    { sql: "f.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: HISTORY_PAGE_DEFAULT,
  maxLimit: HISTORY_PAGE_MAX,
};

export interface HistoryPageRequest {
  cursor?: string;
  limit?: number;
}

export type HistoryPage<Item> =
  { items: Item[]; completeness: Completeness } | { outcome: "invalid_cursor"; reason: string };

export function readAuditPage(
  db: DatabaseSync,
  knowledgeId: string,
  projectId: string,
  request: HistoryPageRequest,
  scope: KeysetScope = { databaseId: readDatabaseId(db) },
): HistoryPage<KnowledgeAuditRecord> {
  const page = runKeyset(
    db,
    KNOWLEDGE_AUDIT_BY_OCCURRED,
    { ...request, filter: { knowledgeId, projectId } },
    (plan) => ({
      sql: `SELECT a.id, a.knowledge_id, a.project_id, a.action, a.before_json, a.after_json, a.changed_fields_json,
                   a.occurred_at, a.sequence, a.walk_seq
            FROM knowledge_audit a
            WHERE a.knowledge_id = ? AND a.project_id = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [knowledgeId, projectId, ...plan.whereParameters],
    }),
    scope,
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  return { items: page.items.map(toKnowledgeAudit), completeness: page.completeness };
}

export function readFeedbackPage(
  db: DatabaseSync,
  knowledgeId: string,
  request: HistoryPageRequest,
  scope: KeysetScope = { databaseId: readDatabaseId(db) },
): HistoryPage<KnowledgeFeedbackRecord> {
  const page = runKeyset(
    db,
    KNOWLEDGE_FEEDBACK_BY_OCCURRED,
    { ...request, filter: { knowledgeId } },
    (plan) => ({
      sql: `SELECT f.id, f.kind, f.session_id, s.title AS session_title, f.occurred_at, f.walk_seq
            FROM knowledge_feedback f LEFT JOIN sessions s ON s.id = f.session_id
            WHERE f.knowledge_id = ? AND ${LIVE_FEEDBACK_SQL("f")} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [knowledgeId, ...plan.whereParameters],
    }),
    scope,
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  return {
    items: page.items.map((item): KnowledgeFeedbackRecord => ({
      id: item.id,
      kind: item.kind,
      ...(item.session_id ? { sessionId: item.session_id } : {}),
      ...(item.session_title ? { sessionTitle: item.session_title } : {}),
      occurredAt: item.occurred_at,
    })),
    completeness: page.completeness,
  };
}

export type HistoryCursorPage =
  | { list: "history"; items: KnowledgeAuditRecord[]; completeness: Completeness }
  | { list: "feedback"; items: KnowledgeFeedbackRecord[]; completeness: Completeness }
  | { outcome: "invalid_cursor"; reason: string };

/** A cursor is bound to the list it came from; the audit list is tried first, then the feedback list. */
export function readHistoryCursorPage(
  db: DatabaseSync,
  knowledgeId: string,
  projectId: string,
  request: HistoryPageRequest & { cursor: string },
  scope: KeysetScope = { databaseId: readDatabaseId(db) },
): HistoryCursorPage {
  const audit = readAuditPage(db, knowledgeId, projectId, request, scope);
  if (!("outcome" in audit)) return { list: "history", ...audit };
  if (audit.reason !== "other_query") return audit;
  const feedback = readFeedbackPage(db, knowledgeId, request, scope);
  return "outcome" in feedback ? feedback : { list: "feedback", ...feedback };
}
