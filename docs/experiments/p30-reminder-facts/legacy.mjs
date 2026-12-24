// The frozen old formula: what one reminder's `source_revision` was taken over, by name, and the hash itself. It answers
// for one key, so neither the newest-200 lists nor a paused project hides a row from it. run-scenarios.mjs holds it to
// the product's own `sourceRevision` in every state the scenarios reach.
import { createHash } from "node:crypto";
import { load } from "./world.mjs";

const { KnowledgeService } = await load("knowledge-service.js");
const { KnowledgePageService } = await load("knowledge-page-service.js");
const { ProjectRepository } = await load("project-repository.js");

const unavailable = () => {
  throw new Error("Not available to the fingerprint.");
};

/** Services with nothing cached, as `stored-time-hashes.ts` builds them. */
export function services(db) {
  const projects = new ProjectRepository(db);
  const knowledge = new KnowledgeService(db, {
    checkProjectRoot: unavailable,
    getProjectById: (id) => projects.getById(id),
    searchKnowledge: unavailable,
    searchKnowledgeByCursor: unavailable,
  });
  const pages = new KnowledgePageService(db, { checkProjectRoot: unavailable, checkProjectById: unavailable });
  return { knowledge, pages };
}

/** Reads as if the project were tracked: a paused one keeps its reminders for when it is resumed. */
function asTracked(db, projectId, read) {
  db.exec("SAVEPOINT as_tracked");
  try {
    db.prepare("UPDATE projects SET status = 'tracked' WHERE id = ?").run(projectId);
    return read();
  } finally {
    db.exec("ROLLBACK TO as_tracked; RELEASE as_tracked");
  }
}

function knowledgePointer(db, projectId, sourceId) {
  const item = asTracked(db, projectId, () => services(db).knowledge.inDoubtOf(projectId, sourceId));
  if (!item) return undefined;
  return {
    reason: item.review ? "review" : "stale",
    count: item.possiblyStale?.sessionCount ?? 0,
    updatedAt: item.review?.at ?? item.possiblyStale?.completedAt ?? item.updatedAt,
    fingerprint: [item.updatedAt, item.review, item.possiblyStale],
    names: ["updatedAt", "review", "possiblyStale"],
  };
}

const FINISHED = "voided_at IS NULL AND COALESCE(json_extract(verification_json, '$.status'), '') <> 'in_progress'";
const ARRIVALS = `SELECT json_array(COUNT(id), MAX(COALESCE(content_updated_at, updated_at)), MAX(id)) AS text
  FROM sessions WHERE project_id = ? AND ${FINISHED}`;

export function pageRecord(db, projectId, pageId) {
  const row = db.prepare("SELECT * FROM knowledge_pages WHERE id = ? AND project_id = ?").get(pageId, projectId);
  if (!row) return undefined;
  const late = new Map();
  const [page] = services(db).pages.toRecords([row], undefined, late);
  return { row, page, late: late.get(pageId) ?? [] };
}

function pagePointer(db, projectId, sourceId) {
  const read = pageRecord(db, projectId, sourceId);
  if (!read) return undefined;
  const { row, page, late } = read;
  if (!page.needsReview && !page.updateRequestedAt && page.newSessionCount < 3) return undefined;
  const { covered_through_completed_at: time, covered_through_session_id: id } = row;
  const later = db.prepare(`${ARRIVALS} AND completed_at > ?`).get(projectId, time ?? "").text;
  const tied = db.prepare(`${ARRIVALS} AND completed_at = ? AND id > ?`).get(projectId, time, id).text;
  return {
    reason: page.needsReview ? "review" : page.updateRequestedAt ? "requested" : "new_data",
    count: page.newSessionCount,
    updatedAt: page.updateRequestedAt ?? page.updatedAt,
    target: { slug: page.slug },
    fingerprint: [
      page.version,
      page.updatedAt,
      page.checkedThrough,
      page.reviewSections,
      later,
      ...(tied.startsWith("[0,") ? [] : [tied]),
      ...(late.length > 0 ? [[...late].sort()] : []),
    ],
    names: ["version", "updatedAt", "checkedThrough", "reviewSections", "laterSessions", "sameInstant", "late"],
  };
}

/** One row of a request, a decision or a project's count; undefined when nothing is left to remind of. */
const ROWS = {
  decision: `SELECT 'pending' AS reason, 1 AS count, s.completed_at AS updatedAt
    FROM session_decisions d JOIN sessions s ON s.id = d.session_id
    WHERE d.project_id = ? AND d.id = ? AND s.voided_at IS NULL AND d.origin = 'agent_autonomous'
      AND d.review_status = 'pending' AND d.retired_at IS NULL`,
  synthesis: `SELECT status AS reason, json_array_length(source_session_ids_json) AS count, requested_at AS updatedAt,
      period, range_from, range_to
    FROM report_synthesis_requests WHERE project_id = ? AND id = ? AND status IN ('pending', 'processing', 'failed')`,
  backfill: `SELECT status AS reason, json_array_length(source_session_ids_json) AS count, requested_at AS updatedAt
    FROM metadata_backfill_requests WHERE project_id = ? AND id = ? AND status IN ('pending', 'processing', 'failed')`,
  outstanding: `SELECT 'open' AS reason, COUNT(*) AS count, MAX(s.completed_at) AS updatedAt,
      json_array(COUNT(*), MAX(o.updated_at), MAX(o.id)) AS fingerprint
    FROM outstanding_items o JOIN sessions s ON s.id = o.source_session_id
    WHERE s.project_id = ? AND o.project_id = ? AND o.status = 'pending' AND s.voided_at IS NULL HAVING COUNT(*) > 0`,
  metadata: `SELECT 'missing' AS reason, COUNT(*) AS count, MAX(completed_at) AS updatedAt,
      json_array(COUNT(*), MAX(COALESCE(content_updated_at, updated_at)), MAX(id)) AS fingerprint
    FROM sessions WHERE project_id = ? AND project_id = ? AND voided_at IS NULL
      AND (changed_files_confirmed = 0 OR verification_json IS NULL) HAVING COUNT(*) > 0`,
};

function rowPointer(db, kind, projectId, sourceId) {
  const row = db.prepare(ROWS[kind]).get(projectId, sourceId);
  if (!row) return undefined;
  const { reason, count, updatedAt, fingerprint, period, range_from: from, range_to: to } = row;
  return { reason, count, updatedAt, fingerprint, ...(period ? { target: { period, from, to } } : {}) };
}

/** The reminder of one key as the old formula sees it now, or undefined when there is none. */
export function pointerOf(db, { kind, projectId, sourceId }) {
  const found =
    kind === "knowledge"
      ? knowledgePointer(db, projectId, sourceId)
      : kind === "knowledge_page"
        ? pagePointer(db, projectId, sourceId)
        : rowPointer(db, kind, projectId, sourceId);
  if (!found) return undefined;
  const target = { kind, sourceId, projectId, ...found.target };
  return { ...found, kind, projectId, sourceId, target, id: JSON.stringify([kind, projectId, sourceId]) };
}

export const sha = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function legacyRevision({ id, reason, count, updatedAt, target, fingerprint }) {
  return sha([id, reason, count, updatedAt, target, fingerprint]);
}

/** The parts by name, to say which one moved. */
export function legacyParts(pointer) {
  const { reason, count, updatedAt, target, fingerprint, names } = pointer;
  const parts = { reason, count, "updated_at（清單時間）": updatedAt, target };
  const values = Array.isArray(fingerprint) ? fingerprint : [fingerprint];
  values.forEach((value, at) => {
    const name = names?.[at] ?? "fingerprint";
    if (value && typeof value === "object" && !Array.isArray(value))
      for (const [key, inner] of Object.entries(value)) parts[`${name}.${key}`] = inner;
    else parts[name] = value;
  });
  return parts;
}

export const movedParts = (before, after) => {
  const [left, right] = [legacyParts(before), legacyParts(after)];
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(
    (name) => JSON.stringify(left[name]) !== JSON.stringify(right[name]),
  );
};
