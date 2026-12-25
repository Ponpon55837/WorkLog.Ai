/**
 * The reminder revision of the releases before 1.8, frozen: a stored one of that form is compared with nothing else. It
 * is computed by key, so neither a paused project nor a list's limit hides a row from it. The rows are read here, from
 * the columns as those releases stored them; only the comparison of files with patterns and of a page with its Sessions
 * is shared with the services.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AttentionKind } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { type InDoubtRow, KnowledgeService, toInDoubtCandidate } from "./knowledge-service.js";
import { NOT_IN_PROGRESS } from "./knowledge-page-progress.js";
import { KnowledgePageService } from "./knowledge-page-service.js";
import { byIdList, idListJson, PROJECT_NAME_SQL, SESSION_COLUMN_SQL } from "./query/single-candidate.js";

export interface LegacyReaders {
  knowledge: Pick<KnowledgeService, "inDoubtAmong">;
  pages: Pick<KnowledgePageService, "recordsWithLate">;
}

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

function knowledgeRows(
  db: DatabaseSync,
  { knowledge }: LegacyReaders,
  projectId: string,
  ids: readonly string[],
): LegacyRow[] {
  const rows = db
    .prepare(
      `SELECT k.id, k.project_id, ${PROJECT_NAME_SQL("k")} AS project_name, k.session_id, k.title, k.created_at,
         k.updated_at, k.applies_to_json, k.last_confirmed_at, k.last_confirmed_session_id, k.review_json
       FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
       WHERE k.project_id = ? AND k.status = 'active'`,
    )
    .all(idListJson(ids), projectId) as unknown as InDoubtRow[];
  return knowledge.inDoubtAmong(rows.map(toInDoubtCandidate)).map(({ id, updatedAt, review, possiblyStale }) => ({
    source_id: id,
    reason: review ? "review" : "stale",
    count: possiblyStale?.sessionCount ?? 0,
    updated_at: review?.at ?? possiblyStale?.completedAt ?? updatedAt,
    fingerprint: [updatedAt, review, possiblyStale],
  }));
}

function pageRows(db: DatabaseSync, { pages }: LegacyReaders, projectId: string, ids: readonly string[]): LegacyRow[] {
  const arrivals = (after: string) =>
    `(SELECT json_array(COUNT(s.id),MAX(COALESCE(s.content_updated_at,s.updated_at)),MAX(s.id))
      FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
      WHERE s.project_id=kp.project_id AND s.voided_at IS NULL AND ${NOT_IN_PROGRESS} AND ${after})`;
  const waiting = new Map(
    (
      db
        .prepare(
          `SELECT kp.id,
             ${arrivals("s.completed_at>COALESCE(kp.covered_through_completed_at,'')")} AS later,
             ${arrivals("s.completed_at=kp.covered_through_completed_at AND s.id>kp.covered_through_session_id")} AS tied
           FROM ${byIdList("sqlite_autoindex_knowledge_pages_1", "kp")} ON kp.id = ids.value WHERE kp.project_id = ?`,
        )
        .all(idListJson(ids), projectId) as Array<{ id: string; later: string; tied: string }>
    ).map((row) => [row.id, row]),
  );
  const { items, late } = pages.recordsWithLate(projectId, ids);
  return items
    .filter((page) => page.needsReview || page.updateRequestedAt || page.newSessionCount >= 3)
    .map((page) => {
      const { later, tied } = waiting.get(page.id)!;
      const passed = late.get(page.id);
      return {
        source_id: page.id,
        reason: page.needsReview ? "review" : page.updateRequestedAt ? "requested" : "new_data",
        count: page.newSessionCount,
        updated_at: page.updateRequestedAt ?? page.updatedAt,
        target: { slug: page.slug },
        fingerprint: [
          page.version,
          page.updatedAt,
          page.checkedThrough,
          page.reviewSections,
          later,
          ...(tied.startsWith("[0,") ? [] : [tied]),
          ...(passed ? [[...passed].sort()] : []),
        ],
      };
    });
}

/** The revision a release before 1.8 would store now for each of `ids` that has a reminder, by source id. */
export function legacyRevisions(
  db: DatabaseSync,
  readers: LegacyReaders,
  kind: AttentionKind,
  projectId: string,
  ids: readonly string[],
): Map<string, string> {
  const rows =
    kind === "knowledge"
      ? knowledgeRows(db, readers, projectId, ids)
      : kind === "knowledge_page"
        ? pageRows(db, readers, projectId, ids)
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
