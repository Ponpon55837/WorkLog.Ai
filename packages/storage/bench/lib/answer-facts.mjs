/*
 * The size of a read's answer, counted from the tables the user's writes fill (sessions, knowledge, evidence, ...) and
 * never through what the measured read uses: no projection table, no full-text index. A wrong read therefore cannot
 * move the number it is judged by (lib/answer-costs.mjs). The synthetic data spells every file one way, so a file is
 * its stored text here; a file listed twice by one Session does not occur in it.
 */

/**
 * @typedef {import("node:sqlite").DatabaseSync} DatabaseSync
 * @typedef {Record<string, number>} AnswerFacts how many of each thing the answer is made of
 */

/** A Session that lists more files than this counts for no hotspot and is no related work. */
const BROAD_CHANGE_FILES = 20;
const LISTED_FILE_PREVIEW = 5;

/**
 * The one number a counting query answers.
 * @param {DatabaseSync} db
 * @param {string} sql
 * @param {Array<string | number>} parameters
 * @returns {number}
 */
function countOf(db, sql, ...parameters) {
  return Number(Object.values(db.prepare(sql).get(...parameters) ?? { n: 0 })[0]);
}

/**
 * What the graph's totals of one project count.
 * @param {DatabaseSync} db
 * @param {{ projectId: string }} scope
 * @returns {AnswerFacts}
 */
export function graphTotalsFacts(db, { projectId }) {
  const live = "SELECT id FROM sessions WHERE project_id = ?1 AND voided_at IS NULL";
  const linkRows = `SELECT COUNT(*) FROM session_links WHERE removed_at IS NULL AND session_id IN (${live})`;
  // The "+" keeps the other end a filter: sought together, the two lists are walked as pairs.
  const links = countOf(db, `${linkRows} AND +related_session_id IN (${live})`, projectId);
  return {
    sessions: countOf(db, `SELECT COUNT(*) FROM (${live})`, projectId),
    files: countOf(
      db,
      `SELECT COUNT(DISTINCT file.value) FROM sessions s, json_each(s.changed_files_json) file
        WHERE s.project_id = ? AND s.voided_at IS NULL`,
      projectId,
    ),
    links,
    droppedLinks: countOf(db, linkRows, projectId) - links,
    evidence: countOf(
      db,
      `SELECT COUNT(*) FROM evidence WHERE voided_at IS NULL AND session_id IN (${live})`,
      projectId,
    ),
    knowledge: countOf(db, "SELECT COUNT(*) FROM knowledge WHERE project_id = ? AND status = 'active'", projectId),
  };
}

/**
 * The live Sessions of a project that changed one file.
 * @param {DatabaseSync} db
 * @param {{ projectId: string, path: string }} file
 * @returns {AnswerFacts}
 */
export function fileSessionsFacts(db, { projectId, path }) {
  return {
    sessions: countOf(
      db,
      `SELECT COUNT(*) FROM sessions s WHERE s.project_id = ? AND s.voided_at IS NULL
         AND EXISTS (SELECT 1 FROM json_each(s.changed_files_json) file WHERE file.value = ?)`,
      projectId,
      path,
    ),
  };
}

/**
 * What the hotspots of a range of days count: the Sessions, their changes (one Session, one file), the files they are
 * in, and the first `limit` files with the newest Sessions each shows.
 * @param {DatabaseSync} db
 * @param {{ from: string, to: string, limit: number }} range
 * @returns {AnswerFacts}
 */
export function hotspotFacts(db, { from, to, limit }) {
  const changes = /** @type {Array<{ file: string, session: string, completed: string }>} */ (
    /** @type {unknown} */ (
      db
        .prepare(
          `SELECT s.project_id || ' ' || file.value AS file, s.id AS session, s.completed_at AS completed
             FROM sessions s JOIN projects p ON p.id = s.project_id AND p.status = 'tracked',
                  json_each(s.changed_files_json) file
            WHERE s.voided_at IS NULL AND date(s.completed_at) BETWEEN ? AND ?
              AND json_array_length(s.changed_files_json) <= ${BROAD_CHANGE_FILES}
            ORDER BY s.completed_at DESC, s.walk_seq DESC`,
        )
        .all(from, to)
    )
  );
  const files = [...Map.groupBy(changes, (change) => change.file)];
  // The read's order: most Sessions, then the newest change, then the path and the project. Every synthetic Session
  // passed its verification, so the count of failures orders nothing.
  const orderKey = (/** @type {string} */ file) => file.split(" ").reverse().join(" ");
  const listed = files
    .sort(
      ([fileA, a], [fileB, b]) =>
        b.length - a.length ||
        Number(b[0].completed > a[0].completed) - Number(b[0].completed < a[0].completed) ||
        (orderKey(fileA) < orderKey(fileB) ? -1 : 1),
    )
    .slice(0, limit);
  const previews = listed.flatMap(([, sessions]) => sessions.slice(0, LISTED_FILE_PREVIEW));
  return {
    sessions: new Set(changes.map((change) => change.session)).size,
    changes: changes.length,
    files: files.length,
    projects: countOf(db, "SELECT COUNT(*) FROM projects WHERE status = 'tracked'"),
    listedFiles: listed.length,
    previews: previews.length,
    previewedSessions: new Set(previews.map((change) => change.session)).size,
  };
}

/**
 * The Sessions whose stored text holds one word, live and voided: the substring comparison the search index stands in
 * for.
 * @param {DatabaseSync} db
 * @param {{ word: string }} query
 * @returns {AnswerFacts}
 */
export function textMatchFacts(db, { word }) {
  const holds = (/** @type {string} */ text) => `instr(lower(${text}), ?1) > 0`;
  const matching = `SELECT COUNT(*) FROM sessions s WHERE (
      ${holds("s.title")} OR ${holds("s.summary")}
      OR EXISTS (SELECT 1 FROM json_tree(s.work_summary_json) line WHERE line.type = 'text' AND ${holds("line.value")})
      OR EXISTS (SELECT 1 FROM json_each(s.changed_files_json) file WHERE ${holds("file.value")})
      OR EXISTS (SELECT 1 FROM work_events e WHERE e.session_id = s.id AND ${holds("e.summary")}))`;
  return {
    matches: countOf(db, `${matching} AND s.voided_at IS NULL`, word),
    voidedMatches: countOf(db, `${matching} AND s.voided_at IS NOT NULL`, word),
  };
}

/**
 * What related work compares: the files of the start Session, the other Sessions of its project that changed one of
 * them (not linked to it, few enough files), and the pairs (Session, shared file).
 * @param {DatabaseSync} db
 * @param {{ sessionId: string }} start
 * @returns {AnswerFacts}
 */
export function relatedWorkFacts(db, { sessionId }) {
  const shared = `
    FROM sessions start, json_each(start.changed_files_json) own
    JOIN sessions s ON s.project_id = start.project_id AND s.id <> start.id AND s.voided_at IS NULL
     AND s.changed_files_confirmed = 1 AND json_array_length(s.changed_files_json) <= ${BROAD_CHANGE_FILES}
    JOIN json_each(s.changed_files_json) file ON file.value = own.value
   WHERE start.id = ?1 AND json_array_length(start.changed_files_json) <= ${BROAD_CHANGE_FILES}
     AND NOT EXISTS (SELECT 1 FROM session_links l WHERE l.removed_at IS NULL
       AND ((l.session_id = start.id AND l.related_session_id = s.id)
         OR (l.related_session_id = start.id AND l.session_id = s.id)))`;
  return {
    files: countOf(
      db,
      `SELECT COUNT(*) FROM sessions start, json_each(start.changed_files_json)
        WHERE start.id = ? AND json_array_length(start.changed_files_json) <= ${BROAD_CHANGE_FILES}`,
      sessionId,
    ),
    sessions: countOf(db, `SELECT COUNT(DISTINCT s.id) ${shared}`, sessionId),
    sharedFiles: countOf(db, `SELECT COUNT(*) ${shared}`, sessionId),
  };
}

/**
 * What a recall ranks: the texts (a Session's title and summary, a Knowledge's title and body) that hold one of the
 * words, how many hold each word, and the Knowledge among them with its feedback. The words of a measured recall occur
 * in no other text of the synthetic data; one that did would break the equality of the rows read with these facts.
 * @param {DatabaseSync} db
 * @param {{ words: string[] }} query
 * @returns {AnswerFacts}
 */
export function recallFacts(db, { words }) {
  const lowered = words.map((word) => word.toLowerCase());
  const holds = (/** @type {string} */ text) =>
    lowered.filter((word) =>
      text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .includes(word),
    ).length;
  const textsOf = (/** @type {string} */ sql) =>
    /** @type {Array<{ id: string, texts: number[] }>} */ (
      /** @type {Array<{ id: string, a: string, b: string }>} */ (/** @type {unknown} */ (db.prepare(sql).all())).map(
        ({ id, a, b }) => ({ id, texts: [holds(a), holds(b)].filter((words) => words > 0) }),
      )
    ).filter(({ texts }) => texts.length > 0);
  const tracked = "project_id IN (SELECT id FROM projects WHERE status = 'tracked')";
  const sessions = textsOf(
    `SELECT id, title AS a, summary AS b FROM sessions WHERE voided_at IS NULL AND ${tracked}`,
  ).flatMap(({ texts }) => texts);
  const knowledge = textsOf(`SELECT id, title AS a, body AS b FROM knowledge WHERE status = 'active' AND ${tracked}`);
  const knowledgeTexts = knowledge.flatMap(({ texts }) => texts);
  const wordMatches = [...sessions, ...knowledgeTexts].reduce((sum, held) => sum + held, 0);
  // One word is matched by the ranking itself; only several words are listed one by one, to say which text holds which.
  const listed = words.length > 1;
  return {
    sessionTexts: sessions.length,
    knowledgeTexts: knowledgeTexts.length,
    wordMatches,
    words: words.length,
    listedMatches: listed ? wordMatches : 0,
    listedWords: listed ? words.length : 0,
    knowledge: knowledge.length,
    ...feedbackFacts(
      db,
      knowledge.map(({ id }) => id),
    ),
  };
}

/**
 * The feedback of a list of Knowledge, and how many of them have any.
 * @param {DatabaseSync} db
 * @param {string[]} ids
 * @returns {{ feedback: number, knowledgeWithFeedback: number }}
 */
function feedbackFacts(db, ids) {
  const from = "FROM knowledge_feedback WHERE reversed_at IS NULL AND knowledge_id IN (SELECT value FROM json_each(?))";
  const list = JSON.stringify(ids);
  return {
    feedback: countOf(db, `SELECT COUNT(*) ${from}`, list),
    knowledgeWithFeedback: countOf(db, `SELECT COUNT(DISTINCT knowledge_id) ${from}`, list),
  };
}
