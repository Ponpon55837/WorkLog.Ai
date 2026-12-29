/*
 * Which Knowledge waits for a person, from the feedback and the Sessions alone: contradicted since its last
 * confirmation, or possibly stale because a later Session changed what it applies to (docs/architecture.md). The
 * product keeps the answer in knowledge_waiting; this never reads it.
 */
import { TRACKED, oncePerState } from "../answer-facts.mjs";

/**
 * @typedef {import("node:sqlite").DatabaseSync} DatabaseSync
 * @typedef {{ id: string, project: string, createdAt: string, ownSession: string | null, appliesTo: string[] }} JudgedKnowledge
 * @typedef {{ knowledge: string, contradicts: number, session: string | null, at: string | null, seen: string[] }} Report what a Session or a person said of a Knowledge; `at` is null for a voided Session's
 * @typedef {{ session: string, at: string }} Change
 */

/** A Session that lists more files than this says nothing about any one of them. */
export const BROAD_CHANGE_FILES = 20;

/** The Sessions whose files put a Knowledge in doubt: live, their files confirmed, few enough of them. */
export const TELLING_SESSION = `s.voided_at IS NULL AND s.changed_files_confirmed = 1
  AND json_array_length(s.changed_files_json) <= ${BROAD_CHANGE_FILES}`;

/**
 * The active Knowledge `where` names, its path patterns in lower case.
 * @param {DatabaseSync} db
 * @param {string} where
 * @param {string[]} parameters
 * @returns {JudgedKnowledge[]}
 */
export function knowledgeOf(db, where, ...parameters) {
  return db
    .prepare(
      `SELECT id, project_id AS project, created_at AS createdAt, session_id AS ownSession, applies_to_json AS entries
         FROM knowledge WHERE status = 'active' AND ${where}`,
    )
    .all(...parameters)
    .map(({ id, project, createdAt, ownSession, entries }) => ({
      id: String(id),
      project: String(project),
      createdAt: String(createdAt),
      ownSession: ownSession === null ? null : String(ownSession),
      appliesTo: JSON.parse(String(entries ?? "[]")).map((/** @type {string} */ entry) => entry.toLowerCase()),
    }));
}

/**
 * The reports nobody took back, by Knowledge.
 * @param {DatabaseSync} db
 * @returns {Map<string, Report[]>}
 */
export function reportsByKnowledge(db) {
  const rows = db
    .prepare(
      `SELECT f.knowledge_id AS knowledge, f.kind = 'contradicted' AS contradicts, f.session_id AS session,
              CASE WHEN f.session_id IS NULL THEN f.occurred_at WHEN s.voided_at IS NULL THEN s.completed_at END AS at,
              COALESCE(f.seen_json, '[]') AS seen
         FROM knowledge_feedback f LEFT JOIN sessions s ON s.id = f.session_id WHERE f.reversed_at IS NULL`,
    )
    .all()
    .map(({ seen, ...row }) => /** @type {Report} */ ({ ...row, seen: JSON.parse(String(seen)) }));
  return Map.groupBy(rows, ({ knowledge }) => knowledge);
}

/**
 * When a Knowledge was last confirmed ("" for never), and whether something contradicts it since that nobody looked at.
 * @param {Report[]} reports
 */
export function standingOf(reports) {
  const heard = reports.flatMap(({ at, ...report }) => (at === null ? [] : [{ ...report, at }]));
  const confirmed = heard.reduce((last, { contradicts, at }) => (!contradicts && at > last ? at : last), "");
  const seen = new Set(reports.flatMap((report) => report.seen));
  const contradicted = heard.some(
    ({ contradicts, at, session }) => contradicts && at > confirmed && !(session !== null && seen.has(session)),
  );
  return { confirmed, contradicted };
}

/**
 * Whether a pattern covers a path, both in lower case. A pattern of the synthetic data is a path, or a folder and "/**".
 * @param {string} pattern
 * @param {string} path
 */
export const covers = (pattern, path) =>
  pattern.endsWith("/**") ? path.startsWith(pattern.slice(0, -2)) : path === pattern;

/**
 * The part of a pattern the product seeks it by: the last one written out, a folder's own name before "/**".
 * @param {string} pattern
 */
export const anchorOf = (pattern) =>
  pattern
    .split("/")
    .filter((part) => part && !part.includes("*"))
    .at(-1) ?? "";

/**
 * The newest Sessions that changed something under each pattern of the Knowledge, `kept` of them: one more than those
 * the caller leaves out.
 * @param {DatabaseSync} db
 * @param {JudgedKnowledge[]} knowledge
 * @param {number} kept
 * @returns {Map<string, Change[]>} by project and pattern
 */
function newestChanges(db, knowledge, kept) {
  /** @type {Map<string, Change[]>} */
  const newest = new Map(
    knowledge.flatMap(({ project, appliesTo }) => appliesTo.map((pattern) => [`${project} ${pattern}`, []])),
  );
  const changes = db
    .prepare(
      `SELECT s.id AS session, s.project_id AS project, s.completed_at AS at, lower(file.value) AS path
         FROM sessions s, json_each(s.changed_files_json) file
        WHERE s.project_id IN (SELECT value FROM json_each(?)) AND ${TELLING_SESSION} ORDER BY s.completed_at DESC`,
    )
    .iterate(JSON.stringify([...new Set(knowledge.map(({ project }) => project))]));
  for (const { session, project, at, path } of changes) {
    const folders = String(path).split("/").slice(0, -1);
    const patterns = [String(path), ...folders.map((_, depth) => `${folders.slice(0, depth + 1).join("/")}/**`)];
    for (const pattern of patterns) {
      const found = newest.get(`${project} ${pattern}`);
      if (found && found.length < kept && found.every((change) => change.session !== session))
        found.push({ session: String(session), at: String(at) });
    }
  }
  return newest;
}

/**
 * Each Knowledge with its standing, and whether a Session but its own and `except` changed what it applies to since
 * it was confirmed.
 * @param {DatabaseSync} db
 * @param {JudgedKnowledge[]} knowledge
 * @param {string} [except]
 */
export function judged(db, knowledge, except) {
  const reports = reportsByKnowledge(db);
  const newest = newestChanges(db, knowledge, except === undefined ? 2 : 3);
  return knowledge.map((one) => {
    const { confirmed, contradicted } = standingOf(reports.get(one.id) ?? []);
    const since = confirmed > one.createdAt ? confirmed : one.createdAt;
    const changed = one.appliesTo.some((pattern) =>
      newest
        .get(`${one.project} ${pattern}`)
        ?.some(({ session, at }) => session !== one.ownSession && session !== except && at > since),
    );
    return { one, since, contradicted, changed };
  });
}

/**
 * The Knowledge of the tracked projects that waits for a person.
 * @param {DatabaseSync} db
 */
function waiting(db) {
  const all = judged(db, knowledgeOf(db, `project_id IN ${TRACKED}`));
  return {
    contradicted: all.filter(({ contradicted }) => contradicted).map(({ one }) => one),
    stale: all.filter(({ contradicted, changed }) => changed && !contradicted).map(({ one }) => one),
  };
}

/**
 * The same, counted once per state of the database: two reads ask it at every state, and it walks every Session.
 * @param {DatabaseSync} db
 */
export const waitingKnowledge = (db) => oncePerState(db, "waiting Knowledge", () => waiting(db));
