/**
 * The reminder revision of the releases before 1.8, frozen: a stored one of that form is compared with nothing else. It
 * is computed by key, so neither a paused project nor a list's limit hides a row from it. The formula is 1.7.36's over
 * the values as that release stored them, so it holds only on a database migration 57 has not rewritten.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AttentionKind } from "@work-intelligence/core";
import { releasedKnowledgeInDoubt } from "./attention-legacy-knowledge.js";
import { releasedPages } from "./attention-legacy-pages.js";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson, SESSION_COLUMN_SQL } from "./query/single-candidate.js";

interface LegacyRow {
  source_id: string;
  reason: string;
  count: number;
  updated_at: string;
  target?: Record<string, unknown>;
  fingerprint?: unknown;
}

type RowKind = Exclude<AttentionKind, "knowledge" | "knowledge_page">;

const REQUEST_COLUMNS = `r.id AS source_id, r.status AS reason, json_array_length(r.source_session_ids_json) AS count,
  r.requested_at AS updated_at`;

/** Each binds the id list, then the project. */
const ROWS: Record<RowKind, string> = {
  synthesis: `SELECT ${REQUEST_COLUMNS}, r.period, r.range_from, r.range_to
    FROM ${byIdList("sqlite_autoindex_report_synthesis_requests_1", "r")} ON r.id = ids.value WHERE r.project_id = ?`,
  backfill: `SELECT ${REQUEST_COLUMNS}
    FROM ${byIdList("sqlite_autoindex_metadata_backfill_requests_1", "r")} ON r.id = ids.value WHERE r.project_id = ?`,
  decision: `SELECT d.id AS source_id, 'pending' AS reason, 1 AS count,
      ${SESSION_COLUMN_SQL("d", "completed_at")} AS updated_at
    FROM ${byIdList("sqlite_autoindex_session_decisions_1", "d")} ON d.id = ids.value WHERE d.project_id = ?`,
  outstanding: `SELECT ids.value AS source_id, 'open' AS reason, COUNT(*) AS count, MAX(s.completed_at) AS updated_at,
      json_array(COUNT(*),MAX(o.updated_at),MAX(o.id)) AS fingerprint
    FROM ${byIdList("idx_outstanding_items_project_status", "o")} ON o.project_id = ids.value AND o.status = 'pending'
    CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = o.source_session_id
    WHERE ids.value = ? AND s.voided_at IS NULL GROUP BY ids.value`,
  metadata: `SELECT ids.value AS source_id, 'missing' AS reason, COUNT(*) AS count, MAX(s.completed_at) AS updated_at,
      json_array(COUNT(*),MAX(COALESCE(s.content_updated_at,s.updated_at)),MAX(s.id)) AS fingerprint
    FROM ${byIdList("idx_sessions_project_voided_completed", "s")} ON s.project_id = ids.value
    WHERE ids.value = ? AND s.voided_at IS NULL AND (s.changed_files_confirmed = 0 OR s.verification_json IS NULL)
    GROUP BY ids.value`,
};

function rowsOf(db: DatabaseSync, kind: RowKind, projectId: string, ids: readonly string[]): LegacyRow[] {
  const rows = db.prepare(ROWS[kind]).all(idListJson(ids), projectId) as unknown as Array<
    LegacyRow & { period?: string; range_from?: string; range_to?: string }
  >;
  return rows.map(({ period, range_from: from, range_to: to, ...row }) => ({
    ...row,
    target: period ? { period, from, to } : {},
  }));
}

function knowledgeRows(db: DatabaseSync, projectId: string, ids: readonly string[]): LegacyRow[] {
  return releasedKnowledgeInDoubt(db, projectId, ids).map(({ id, updatedAt, review, possiblyStale }) => ({
    source_id: id,
    reason: review ? "review" : "stale",
    count: possiblyStale?.sessionCount ?? 0,
    updated_at: review?.at ?? possiblyStale?.completedAt ?? updatedAt,
    fingerprint: [updatedAt, review, possiblyStale],
  }));
}

function pageRows(db: DatabaseSync, projectId: string, ids: readonly string[]): LegacyRow[] {
  return releasedPages(db, projectId, ids).map(({ id, slug, reason, count, updatedAt, fingerprint }) => ({
    source_id: id,
    reason,
    count,
    updated_at: updatedAt,
    target: { slug },
    fingerprint,
  }));
}

/** The revision a release before 1.8 would store now for each of `ids` that has a reminder, by source id. */
export function legacyRevisions(
  db: DatabaseSync,
  kind: AttentionKind,
  projectId: string,
  ids: readonly string[],
): Map<string, string> {
  const rows =
    kind === "knowledge"
      ? knowledgeRows(db, projectId, ids)
      : kind === "knowledge_page"
        ? pageRows(db, projectId, ids)
        : rowsOf(db, kind, projectId, ids);
  return new Map(
    rows.map(({ source_id: sourceId, reason, count, updated_at: updatedAt, target, fingerprint }) => [
      sourceId,
      createHash("sha256")
        .update(
          JSON.stringify([
            JSON.stringify([kind, projectId, sourceId]),
            reason,
            count,
            updatedAt,
            { kind, sourceId, projectId, ...target },
            fingerprint,
          ]),
        )
        .digest("hex"),
    ]),
  );
}
