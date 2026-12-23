/**
 * A file carries no revision and no basis, so a page leaves with its position stopped before the first Session still
 * pending for it: what the file says was passed was listed, was never read history, or could not matter.
 */
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import {
  arrivalFilter,
  atOrBefore,
  mayReturn,
  NOT_IN_PROGRESS,
  parseBasis,
  readPageBasis,
  readReadableSessions,
  readUnreadCitations,
  returnedAmong,
  type PagePoint,
  type ReviewBasis,
} from "./knowledge-page-progress.js";
import { compareSqlText } from "./sql-text-order.js";
import { parseJson } from "./stored-json.js";

interface ProgressColumns {
  project_id: string;
  version: number;
  sections_json: string;
  reviewed_through_revision: number;
  review_basis_json: string | null;
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
}

type Key = Required<PagePoint>;

const byKey = (left: Key, right: Key) =>
  compareSqlText(left.completedAt, right.completedAt) || compareSqlText(left.id, right.id);

/** The first pending Session of a page by key: one ordered search over the band, plus the returned ones. */
function firstPending(db: DatabaseSync, page: ProgressColumns, now: ReviewBasis, position: PagePoint): Key | undefined {
  const { range, rangeValues, related, relatedValues } = arrivalFilter(
    { projectId: page.project_id, reviewedRevision: page.reviewed_through_revision },
    position,
    Number.MAX_SAFE_INTEGER,
    now,
  );
  const arrival = db
    .prepare(
      `SELECT s.completed_at AS completedAt, s.id FROM ${throughIndex("idx_sessions_project_receipt", "s")}
       WHERE ${range}${related ? ` AND ${related}` : ""}
       ORDER BY s.completed_at, s.id LIMIT 1`,
    )
    .get(...rangeValues, ...relatedValues) as Key | undefined;
  const before = parseBasis(page.review_basis_json);
  const returned =
    before && mayReturn(now, before)
      ? returnedAmong(readReadableSessions(db, page.project_id), now, before, position, page.reviewed_through_revision)
      : [];
  const cited = new Set(now.cited);
  const unread = readUnreadCitations(
    db,
    { projectId: page.project_id, reviewedRevision: page.reviewed_through_revision, stored: before },
    now.cited,
    // One no section cites is among the arrivals or the returned ones while the page can want it.
  ).filter(({ id, visible, ...key }) => visible && cited.has(id) && atOrBefore({ id, ...key }, position));
  return [...(arrival ? [arrival] : []), ...returned, ...unread].sort(byKey)[0];
}

/** `p` when nothing is pending, else the key of the last readable Session before the first pending one. */
export function exportedPageRow(db: DatabaseSync, row: ProjectDataRow): ProjectDataRow {
  const page = db
    .prepare(
      `SELECT project_id, version, sections_json, reviewed_through_revision, review_basis_json,
         covered_through_completed_at, covered_through_session_id
       FROM knowledge_pages WHERE id = ?`,
    )
    .get(String(row.id)) as ProgressColumns | undefined;
  if (!page || page.version === 0 || page.covered_through_completed_at === null) return row;
  const position: PagePoint = {
    completedAt: page.covered_through_completed_at,
    ...(page.covered_through_session_id !== null ? { id: page.covered_through_session_id } : {}),
  };
  const sections = parseJson<Array<{ sourceSessionIds?: string[] }>>(page.sections_json, []);
  const pending = firstPending(
    db,
    page,
    readPageBasis(
      db,
      page.project_id,
      sections.map((section) => ({ sourceSessionIds: section.sourceSessionIds ?? [] })),
    ).basis,
    position,
  );
  if (!pending) return row;
  const last = db
    .prepare(
      `SELECT completed_at, id FROM ${throughIndex("idx_sessions_project_voided_completed", "sessions")}
       WHERE project_id = ? AND voided_at IS NULL AND ${NOT_IN_PROGRESS}
         AND completed_at <= ? AND (completed_at < ? OR id < ?)
       ORDER BY completed_at DESC, id DESC LIMIT 1`,
    )
    .get(page.project_id, pending.completedAt, pending.completedAt, pending.id) as
    { completed_at: string; id: string } | undefined;
  return {
    ...row,
    covered_through_completed_at: last?.completed_at ?? "",
    covered_through_session_id: last?.id ?? null,
    checked_through_session_id: null,
  };
}
