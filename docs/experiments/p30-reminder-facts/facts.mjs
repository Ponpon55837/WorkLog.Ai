// The prototype of the new fingerprint: only facts that travel with the data and that this reminder is about. Each rule
// below is one decision; a wrong version replaces one of them.
import { load } from "./world.mjs";
import { pageRecord, pointerOf, services, sha } from "./legacy.mjs";

const { readPageBasis, candidateUnder } = await load("knowledge-page-progress.js");
const { isChangedFilesMetadataConfirmed } = await load("changed-files-confirmation.js");

export const PREFIX = "2:";
const FINISHED = "voided_at IS NULL AND COALESCE(json_extract(verification_json, '$.status'), '') <> 'in_progress'";
const byPosition = (a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1);

function knowledgeRow(db, id) {
  return db
    .prepare(
      `SELECT id, project_id, session_id, title, body, applies_to_json, tags_json, created_at, updated_at,
         last_confirmed_at, last_confirmed_session_id, review_json FROM knowledge WHERE id = ?`,
    )
    .get(id);
}

/** Where "since" starts, as `stalenessSince` has it. */
const baselineOf = (row) =>
  row.last_confirmed_at && row.last_confirmed_at > row.created_at ? row.last_confirmed_at : row.created_at;

const contentOf = (row) => [row.title, row.body, JSON.parse(row.applies_to_json)];

/** The later focused Sessions that changed a covered file, oldest first, by the product's own matching. */
function hitsOf(db, row) {
  const subject = {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    body: row.body,
    references: [],
    appliesTo: JSON.parse(row.applies_to_json),
    createdAt: row.created_at,
    ...(row.last_confirmed_at ? { lastConfirmedAt: row.last_confirmed_at } : {}),
    ...(row.last_confirmed_session_id ? { lastConfirmedSessionId: row.last_confirmed_session_id } : {}),
    ...(row.session_id ? { sessionId: row.session_id } : {}),
  };
  const later = services(db).knowledge.laterSessionsOf([subject], Number.MAX_SAFE_INTEGER).get(row.id) ?? [];
  return later.map(({ id, completedAt }) => [completedAt, id]).sort(byPosition);
}

/** Sessions of the project after the baseline whose changed files are unknown. */
function unknownAfter(db, row) {
  return db
    .prepare(
      `SELECT id, changed_files_json, changed_files_confirmed FROM sessions
       WHERE project_id = ? AND completed_at > ? AND ${FINISHED}`,
    )
    .all(row.project_id, baselineOf(row))
    .filter(({ id }) => id !== row.session_id && id !== row.last_confirmed_session_id)
    .filter((session) => !isChangedFilesMetadataConfirmed(session.changed_files_json, session.changed_files_confirmed))
    .map(({ id }) => id);
}

/** Every Session that waits for a page: after its position, or late by the product's own list. */
function waitingOf(db, { row, late }) {
  const { covered_through_completed_at: time, covered_through_session_id: id } = row;
  if (time === null) return [];
  const columns = "id, completed_at, changed_files_json, changed_files_confirmed";
  const after = db
    .prepare(
      `SELECT ${columns} FROM sessions WHERE project_id = ? AND ${FINISHED}
         AND (completed_at > ? OR (completed_at = ? AND id > ?))`,
    )
    .all(row.project_id, time, time, id);
  const passed = db.prepare(`SELECT ${columns} FROM sessions WHERE id IN (SELECT value FROM json_each(?))`);
  return [...after, ...passed.all(JSON.stringify(late))];
}

/** Each waiting Session as related, undetermined or unrelated to the page as it is now. */
function judged(db, read) {
  const { basis, evidence } = readPageBasis(db, read.row.project_id, JSON.parse(read.row.sections_json));
  const cited = new Set(basis.cited);
  const relates = candidateUnder({ ...basis, lack: false });
  const result = { related: [], undetermined: [], unrelated: [] };
  for (const session of waitingOf(db, read)) {
    if (cited.has(session.id)) continue;
    const known = isChangedFilesMetadataConfirmed(session.changed_files_json, session.changed_files_confirmed);
    const files = new Set(known ? JSON.parse(session.changed_files_json) : []);
    const place = relates(session.id, files) ? "related" : known && evidence === "full" ? "unrelated" : "undetermined";
    result[place].push([session.completed_at, session.id]);
  }
  for (const list of Object.values(result)) list.sort(byPosition);
  return result;
}

const newestOf = (list) => list.at(-1) ?? null;

export const RULES = {
  conflicts: (db, row) =>
    db
      .prepare(
        `SELECT DISTINCT session_id AS id FROM knowledge_feedback
         WHERE knowledge_id = ? AND kind = 'contradicted' AND reversed_at IS NULL AND occurred_at > ? ORDER BY 1`,
      )
      .all(row.id, row.last_confirmed_at ?? "")
      .map(({ id }) => id),
  reviewContent: () => null,
  knowledgeContent: contentOf,
  hits: (hits) => newestOf(hits),
  staleExtra: () => null,
  pageContent: ({ row }) => [
    row.title,
    row.question,
    JSON.parse(row.sections_json).map(({ heading, content, sourceSessionIds }) => [heading, content, sourceSessionIds]),
  ],
  pagePosition: ({ row }) => [row.covered_through_completed_at, row.covered_through_session_id],
  pageWaiting: ({ related }) => [related.length, newestOf(related)],
  pageReview: ({ page }) =>
    (page.reviewSections ?? []).map(({ heading, sources }) => [
      heading,
      sources.map(({ sourceSessionId, reasons }) => [sourceSessionId, [...reasons].sort()]).sort(),
    ]),
  undetermined: (ids) => ids.length,
  now: () => null,
};

/** The facts of a reminder that exists, and how many records nobody can tell are about it. */
export function factsOf(db, pointer, rules = RULES) {
  const { kind, reason, sourceId, projectId } = pointer;
  if (kind === "knowledge") {
    const row = knowledgeRow(db, sourceId);
    if (reason === "review") {
      const { at, sessionId = null } = JSON.parse(row.review_json);
      const facts = [sourceId, reason, at, sessionId, rules.conflicts(db, row), rules.reviewContent(row), rules.now()];
      return { facts, undetermined: 0 };
    }
    const facts = [sourceId, reason, rules.knowledgeContent(row), baselineOf(row), rules.hits(hitsOf(db, row))];
    const unknown = unknownAfter(db, row);
    return {
      facts: [...facts, rules.staleExtra(pointer, unknown), rules.now()],
      undetermined: rules.undetermined(unknown),
    };
  }
  if (kind === "knowledge_page") {
    const read = pageRecord(db, projectId, sourceId);
    const waiting = judged(db, read);
    const facts = [
      sourceId,
      reason,
      rules.pageContent(read),
      rules.pagePosition(read, db),
      read.row.update_requested_at,
      rules.pageReview(read),
      rules.pageWaiting(waiting),
      rules.now(),
    ];
    return { facts, undetermined: rules.undetermined(waiting.undetermined) };
  }
  // The other five are taken over their own row, or over the open rows they count: no fact of another reminder.
  const { count, updatedAt, target, fingerprint } = pointer;
  return { facts: [sourceId, reason, count, updatedAt, target, fingerprint ?? null, rules.now()], undetermined: 0 };
}

export const revisionOf = (facts) => `${PREFIX}${sha(facts)}`;

/** The reminder of one key under the new rule: its revision and count of undetermined records; undefined when none. */
export function readReminder(db, key, rules = RULES) {
  const pointer = pointerOf(db, key);
  if (!pointer) return undefined;
  const { facts, undetermined } = factsOf(db, pointer, rules);
  return { pointer, facts, undetermined, revision: revisionOf(facts) };
}
