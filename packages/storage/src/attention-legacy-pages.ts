/**
 * The Knowledge page reminders of releases before 1.8, frozen from 1.7.36 (`toRecords` and `attentionPages` in
 * `knowledge-page-service.ts`, the page fingerprint in `attention-service.ts`). Read on a database migration 57 has not
 * rewritten yet: the stored revision is a digest over the values as that release read them.
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { parseChangedFiles, parseJson } from "./stored-json.js";

const NOT_IN_PROGRESS = "COALESCE(json_extract(verification_json, '$.status'), '') <> 'in_progress'";
const MAINTENANCE_SESSION_THRESHOLD = 3;
const LATE_CANDIDATE_LIMIT = 200;
const LINK_EVIDENCE_WEIGHT = 2;
const FILE_EVIDENCE_WEIGHT = 1;
const MAX_EVIDENCE_SECTIONS = 3;
const MIN_SECTION_SCORE = 0.5;
const MAX_SECTIONS_PER_NEW_SESSION = 3;

export interface ReleasedPage {
  id: string;
  slug: string;
  reason: "review" | "requested" | "new_data";
  count: number;
  updatedAt: string;
  fingerprint: unknown[];
}

interface PageRow {
  id: string;
  project_id: string;
  slug: string;
  sections_json: string;
  version: number;
  sourced_through: string | null;
  update_requested_at: string | null;
  updated_at: string;
  checked_through_session_id: string | null;
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
  reviewed_through_revision: number;
}

interface Section {
  heading: string;
  sourceSessionIds: string[];
  sourcedThrough?: string | null;
}

interface Cursor {
  completedAt: string;
  id: string;
}

type Point = { completedAt: string; id?: string };

type CitedRow = {
  id: string;
  project_id: string;
  title: string;
  content_updated_at: string;
  voided_at: string | null;
};

type VoidRow = { target_id: string; action: "voided" | "restored"; occurred_at: string };

const compareCursor = (left: Cursor, right: Cursor): number =>
  left.completedAt.localeCompare(right.completedAt) || left.id.localeCompare(right.id);

/** The first of `sorted` that `isAfter`, by binary search. */
function firstAfter(sorted: readonly Cursor[], isAfter: (cursor: Cursor) => boolean): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (isAfter(sorted[middle]!)) high = middle;
    else low = middle + 1;
  }
  return low;
}

function sessionCoverage(row: PageRow): Point | undefined {
  if (row.covered_through_completed_at !== null) {
    return {
      completedAt: row.covered_through_completed_at,
      ...(row.covered_through_session_id !== null ? { id: row.covered_through_session_id } : {}),
    };
  }
  return row.sourced_through ? { completedAt: row.sourced_through } : undefined;
}

function reviewedThrough(coverage: Point, checked: Cursor | undefined): Point {
  if (!checked) return coverage;
  const ahead =
    coverage.id === undefined
      ? checked.completedAt >= coverage.completedAt
      : compareCursor(checked, { completedAt: coverage.completedAt, id: coverage.id }) >= 0;
  return ahead ? { completedAt: checked.completedAt, id: checked.id } : coverage;
}

const baselineOf = (section: Section, pageSourcedThrough: string | null): string | null =>
  "sourcedThrough" in section ? (section.sourcedThrough ?? null) : pageSourcedThrough;

const citedOf = (sections: readonly Section[]): string[] => [
  ...new Set(sections.flatMap((section) => section.sourceSessionIds)),
];

/** The arrivals at or before the reviewed point that some section of the page takes as its own, at most the limit. */
function lateSessionCount(
  db: DatabaseSync,
  row: PageRow,
  sections: readonly Section[],
  after: Point,
  readRevision: number,
): number {
  const cited = citedOf(sections);
  if (row.version === 0 || cited.length === 0 || readRevision <= row.reviewed_through_revision) return 0;
  const citedJson = JSON.stringify(cited);
  const files = (alias: string) =>
    `json_each(CASE WHEN json_valid(${alias}.changed_files_json) THEN ${alias}.changed_files_json ELSE '[]' END)`;
  const candidates = db
    .prepare(
      `SELECT s.id, s.changed_files_json FROM sessions s
       WHERE s.project_id = ? AND s.receipt_revision > 0 AND s.receipt_revision > ? AND s.receipt_revision <= ?
         AND s.voided_at IS NULL AND ${NOT_IN_PROGRESS}
         AND (s.completed_at < ? OR (s.completed_at = ? AND (? IS NULL OR s.id <= ?)))
         AND (
           EXISTS (
             SELECT 1 FROM session_links l
             WHERE (l.session_id = s.id AND l.related_session_id IN (SELECT value FROM json_each(?)))
                OR (l.related_session_id = s.id AND l.session_id IN (SELECT value FROM json_each(?)))
           )
           OR EXISTS (
             SELECT 1 FROM ${files("s")} f
             WHERE f.value IN (
               SELECT g.value FROM sessions c, ${files("c")} g WHERE c.id IN (SELECT value FROM json_each(?))
             )
           )
         )
       ORDER BY s.receipt_revision ASC, s.id ASC
       LIMIT ?`,
    )
    .all(
      row.project_id,
      row.reviewed_through_revision,
      readRevision,
      after.completedAt,
      after.completedAt,
      after.id ?? null,
      after.id ?? null,
      citedJson,
      citedJson,
      citedJson,
      LATE_CANDIDATE_LIMIT,
    ) as Array<{ id: string; changed_files_json: string }>;
  return mappedCount(db, row.project_id, sections, candidates);
}

/** How many of `newRows` at least one section scores high enough to take. */
function mappedCount(
  db: DatabaseSync,
  projectId: string,
  sections: readonly Section[],
  newRows: ReadonlyArray<{ id: string }>,
): number {
  const sectionsByCited = new Map<string, number[]>();
  sections.forEach((section, index) => {
    for (const id of new Set(section.sourceSessionIds)) {
      const indexes = sectionsByCited.get(id) ?? [];
      indexes.push(index);
      sectionsByCited.set(id, indexes);
    }
  });
  if (sectionsByCited.size === 0 || newRows.length === 0) return 0;
  const newIds = JSON.stringify(newRows.map((session) => session.id));
  const citedIds = JSON.stringify([...sectionsByCited.keys()]);
  const linksByNew = new Map<string, string[]>();
  for (const link of db
    .prepare(
      `SELECT session_id AS new_id, related_session_id AS cited_id FROM session_links
       WHERE session_id IN (SELECT value FROM json_each(?)) AND related_session_id IN (SELECT value FROM json_each(?))
       UNION
       SELECT related_session_id, session_id FROM session_links
       WHERE related_session_id IN (SELECT value FROM json_each(?)) AND session_id IN (SELECT value FROM json_each(?))`,
    )
    .all(newIds, citedIds, newIds, citedIds) as Array<{ new_id: string; cited_id: string }>) {
    const linked = linksByNew.get(link.new_id) ?? [];
    linked.push(link.cited_id);
    linksByNew.set(link.new_id, linked);
  }
  const files = db
    .prepare(
      `SELECT id, changed_files_json FROM sessions
       WHERE project_id = ? AND id IN (SELECT value FROM json_each(?) UNION SELECT value FROM json_each(?))`,
    )
    .all(projectId, newIds, citedIds) as Array<{ id: string; changed_files_json: string }>;
  const filesById = new Map(
    files.map((session) => [session.id, new Set(parseChangedFiles(session.changed_files_json))]),
  );
  const sectionsByFile = new Map<string, Map<number, string[]>>();
  for (const [citedId, indexes] of sectionsByCited) {
    for (const file of filesById.get(citedId) ?? []) {
      const bySection = sectionsByFile.get(file) ?? new Map<number, string[]>();
      for (const index of indexes) {
        const citing = bySection.get(index);
        if (citing) citing.push(citedId);
        else bySection.set(index, [citedId]);
      }
      sectionsByFile.set(file, bySection);
    }
  }
  let mapped = 0;
  for (const session of newRows) {
    const own = new Set(sectionsByCited.get(session.id));
    const scores = new Map<number, number>();
    const credit = (indexes: readonly number[], weight: number) => {
      if (indexes.length === 0 || indexes.length > MAX_EVIDENCE_SECTIONS) return;
      for (const index of indexes) scores.set(index, (scores.get(index) ?? 0) + weight / indexes.length);
    };
    for (const citedId of linksByNew.get(session.id) ?? [])
      credit(sectionsByCited.get(citedId) ?? [], LINK_EVIDENCE_WEIGHT);
    for (const file of filesById.get(session.id) ?? []) {
      const bySection = sectionsByFile.get(file);
      if (!bySection) continue;
      const indexes: number[] = [];
      for (const [index, citing] of bySection) if (citing.some((id) => id !== session.id)) indexes.push(index);
      credit(indexes, FILE_EVIDENCE_WEIGHT);
    }
    const best = [...scores]
      .filter(([index, score]) => score >= MIN_SECTION_SCORE && !own.has(index))
      .slice(0, MAX_SECTIONS_PER_NEW_SESSION);
    if (best.length > 0) mapped += 1;
  }
  return mapped;
}

/** Those of `ids` in one project that 1.7.36 reminded of, with what it took their revision over. */
export function releasedPages(db: DatabaseSync, projectId: string, ids: readonly string[]): ReleasedPage[] {
  const rows = db
    .prepare(
      `SELECT k.id, k.project_id, k.slug, k.sections_json, k.version, k.sourced_through, k.update_requested_at, k.updated_at,
         k.checked_through_session_id, k.covered_through_completed_at, k.covered_through_session_id,
         k.reviewed_through_revision
       FROM ${byIdList("sqlite_autoindex_knowledge_pages_1", "k")} ON k.id = ids.value
       WHERE k.project_id = ?`,
    )
    .all(idListJson(ids), projectId) as unknown as PageRow[];
  if (rows.length === 0) return [];
  const readRevision =
    (
      db.prepare("SELECT data_revision AS revision FROM change_revisions WHERE singleton = 1").get() as
        { revision: number } | undefined
    )?.revision ?? 0;
  const positions = rows.flatMap((row) => sessionCoverage(row)?.completedAt ?? []);
  const completions: Cursor[] =
    positions.length === 0
      ? []
      : (
          db
            .prepare(
              `SELECT id, completed_at FROM sessions
               WHERE project_id = ? AND voided_at IS NULL AND ${NOT_IN_PROGRESS} AND completed_at >= ?
               ORDER BY completed_at ASC, id ASC`,
            )
            .all(
              projectId,
              positions.reduce((least, at) => (at < least ? at : least)),
            ) as Array<{ id: string; completed_at: string }>
        ).map((row) => ({ id: row.id, completedAt: row.completed_at }));
  const checkedOf = db.prepare("SELECT id, project_id, completed_at FROM sessions WHERE id = ?");
  const sectionsByPage = new Map(rows.map((row) => [row.id, parseJson<Section[]>(row.sections_json, [])]));
  const citedIds = JSON.stringify(citedOf([...sectionsByPage.values()].flat()));
  const cited = new Map(
    (
      db
        .prepare(
          `SELECT id, project_id, title, COALESCE(content_updated_at, updated_at) AS content_updated_at, voided_at
           FROM sessions WHERE id IN (SELECT value FROM json_each(?))`,
        )
        .all(citedIds) as CitedRow[]
    ).map((source) => [source.id, source]),
  );
  const voidEvents = new Map<string, VoidRow[]>();
  for (const event of db
    .prepare(
      `SELECT target_id, action, occurred_at FROM void_audit
       WHERE target_type = 'session' AND target_id IN (SELECT value FROM json_each(?))
       ORDER BY occurred_at ASC, rowid ASC`,
    )
    .all(citedIds) as VoidRow[]) {
    const events = voidEvents.get(event.target_id) ?? [];
    events.push(event);
    voidEvents.set(event.target_id, events);
  }
  const arrivals = db.prepare(
    `SELECT json_array(COUNT(s.id),MAX(COALESCE(s.content_updated_at,s.updated_at)),MAX(s.id)) AS fingerprint
     FROM knowledge_pages kp LEFT JOIN ${throughIndex("idx_sessions_project_voided_completed", "s")}
       ON s.project_id=kp.project_id AND s.voided_at IS NULL
       AND COALESCE(json_extract(s.verification_json,'$.status'),'')<>'in_progress' AND s.completed_at>
       COALESCE((SELECT completed_at FROM sessions WHERE id=kp.checked_through_session_id),
         kp.covered_through_completed_at,kp.sourced_through,'')
     WHERE kp.id = ?`,
  );
  return rows.flatMap((row) => {
    const sections = sectionsByPage.get(row.id)!;
    const position = sessionCoverage(row);
    const found = row.checked_through_session_id
      ? (checkedOf.get(row.checked_through_session_id) as
          { id: string; project_id: string; completed_at: string } | undefined)
      : undefined;
    const checked =
      found?.project_id === row.project_id ? { id: found.id, completedAt: found.completed_at } : undefined;
    const sourceStart = !position
      ? completions.length
      : position.id === undefined
        ? firstAfter(completions, (cursor) => cursor.completedAt > position.completedAt)
        : firstAfter(completions, (cursor) => compareCursor(cursor, position as Cursor) > 0);
    const checkedStart = checked ? firstAfter(completions, (cursor) => compareCursor(cursor, checked) > 0) : 0;
    const late =
      position && row.version > 0
        ? lateSessionCount(db, row, sections, reviewedThrough(position, checked), readRevision)
        : 0;
    const count = (position ? Math.max(0, completions.length - Math.max(sourceStart, checkedStart)) : 0) + late;
    const reviewSections = sections.flatMap((section) => {
      const baseline = baselineOf(section, row.sourced_through);
      const sources = [...new Set(section.sourceSessionIds)].flatMap((sourceSessionId) => {
        const source = cited.get(sourceSessionId);
        const reasons = new Set<string>();
        if (!source || source.project_id !== row.project_id) {
          reasons.add("source_missing");
        } else {
          if (!baseline) reasons.add("source_state_unknown");
          else if (source.content_updated_at > baseline) reasons.add("source_updated_after_save");
          for (const event of voidEvents.get(sourceSessionId) ?? []) {
            if (!baseline || event.occurred_at > baseline)
              reasons.add(event.action === "voided" ? "source_voided_after_save" : "source_restored_after_save");
          }
          if (source.voided_at && (!baseline || source.voided_at > baseline)) reasons.add("source_voided_after_save");
        }
        return reasons.size > 0
          ? [
              {
                sourceSessionId,
                title: source?.project_id === row.project_id ? source.title : "來源無法存取",
                reasons: [...reasons],
              },
            ]
          : [];
      });
      return sources.length > 0 ? [{ heading: section.heading, sources }] : [];
    });
    const needsReview = reviewSections.length > 0;
    if (!needsReview && !row.update_requested_at && count < MAINTENANCE_SESSION_THRESHOLD) return [];
    return [
      {
        id: row.id,
        slug: row.slug,
        reason: needsReview ? "review" : row.update_requested_at ? "requested" : "new_data",
        count,
        updatedAt: row.update_requested_at ?? row.updated_at,
        fingerprint: [
          row.version,
          row.updated_at,
          checked ? { sessionId: checked.id, completedAt: checked.completedAt } : undefined,
          needsReview ? reviewSections : undefined,
          (arrivals.get(row.id) as { fingerprint: string }).fingerprint,
        ],
      },
    ];
  });
}
