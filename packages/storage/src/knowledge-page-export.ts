/**
 * A file carries no revision, no basis and no marks. So a page leaves with its position stopped before the first Session
 * still pending for it (what the file says was passed was listed, was never read history, or could not matter), and each
 * section with a baseline no later than any source it names:
 *
 *   C_file(σ) = min( C(σ), min{ T(s) : needsCheck(σ, s) } ), unknown stays unknown
 *
 * A computer that takes the file lists a source when `T(s) >= C_file(σ)` (`PageImport.land`), so it lists every source
 * this one names.
 */
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import {
  arrivalFilter,
  atOrBefore,
  mayReturn,
  knownRevision,
  NOT_IN_PROGRESS,
  parseBasis,
  readChangedCitations,
  readPageBasis,
  readReadableSessions,
  returnedAmong,
  type PagePoint,
  type ReviewBasis,
} from "./knowledge-page-progress.js";
import { baselineOf, parseMarks, sourceNeedsCheck } from "./knowledge-page-source-marks.js";
import { compareSqlText } from "./sql-text-order.js";
import { parseJson } from "./stored-json.js";

interface ProgressColumns {
  project_id: string;
  version: number;
  sections_json: string;
  sourced_through: string | null;
  source_marks_json: string | null;
  reviewed_through_revision: number;
  review_basis_json: string | null;
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
}

type Key = Required<PagePoint>;

type ExportedSection = { sourceSessionIds?: string[]; sourcedThrough?: string | null };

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
  const changed = readChangedCitations(
    db,
    page.project_id,
    now.cited,
    knownRevision(page.reviewed_through_revision, before),
  ).filter((source) => source.visible && atOrBefore(source, position));
  return [...(arrival ? [arrival] : []), ...returned, ...changed].sort(byKey)[0];
}

/**
 * The sections of a row with each baseline lowered to `C_file`, or undefined when none is lower. The cited Sessions of
 * the page are read in one statement: `O(sections x citations)` time, one primary-key lookup per cited Session.
 */
function loweredSections(db: DatabaseSync, page: ProgressColumns, sections: readonly ExportedSection[]) {
  const cited = sections.flatMap((section) => section.sourceSessionIds ?? []);
  if (cited.length === 0) return undefined;
  const sources = new Map(
    (
      db
        .prepare(
          `SELECT id, content_seq AS seq, COALESCE(content_updated_at, updated_at) AS at FROM sessions
           WHERE id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(cited)) as Array<{ id: string; seq: number; at: string }>
    ).map((source) => [source.id, source]),
  );
  const marks = parseMarks(page.source_marks_json);
  let lowered = false;
  const written = sections.map((section, index) => {
    const baseline = baselineOf(section, page.sourced_through);
    if (baseline === null) return section;
    let least = baseline;
    for (const id of section.sourceSessionIds ?? []) {
      const source = sources.get(id);
      if (source && source.at < least && sourceNeedsCheck(marks[index], id, source.seq)) least = source.at;
    }
    if (least === baseline) return section;
    lowered = true;
    return { ...section, sourcedThrough: least };
  });
  return lowered ? written : undefined;
}

/**
 * The position is `p` when nothing is pending, else the key of the last readable Session before the first pending one.
 * The sections are the row's own, with `C_file` baselines.
 */
export function exportedPageRow(db: DatabaseSync, stored: ProjectDataRow): ProjectDataRow {
  const page = db
    .prepare(
      `SELECT project_id, version, sections_json, sourced_through, source_marks_json, reviewed_through_revision,
         review_basis_json, covered_through_completed_at, covered_through_session_id
       FROM knowledge_pages WHERE id = ?`,
    )
    .get(String(stored.id)) as ProgressColumns | undefined;
  if (!page || page.version === 0) return stored;
  const lowered = loweredSections(db, page, parseJson<ExportedSection[]>(String(stored.sections_json), []));
  const row = lowered ? { ...stored, sections_json: JSON.stringify(lowered) } : stored;
  if (page.covered_through_completed_at === null) return row;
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
