/*
 * The size of a read's answer, counted from the tables the user's writes fill (sessions, knowledge, evidence, ...) and
 * never through what the measured read uses: no projection table, no full-text index. A wrong read therefore cannot
 * move the number it is judged by (lib/answer-costs.mjs). A file is its stored text without regard to letter case,
 * and each spelling of it a file of the graph; a file listed twice by one Session does not occur in the synthetic data.
 */

/**
 * @typedef {import("node:sqlite").DatabaseSync} DatabaseSync
 * @typedef {Record<string, number>} AnswerFacts how many of each thing the answer is made of
 * @typedef {{ week: number, completed: string, seq: number, voided: number }} TextMatch a Session that holds a word
 * @typedef {{ project: string, path: string, last: string, failed: number, sessions: string[] }} RankedFile a file changed in a range, its Sessions newest first
 */

/** A Session that lists more files than this counts for no hotspot and is no related work. */
const BROAD_CHANGE_FILES = 20;
const LISTED_FILE_PREVIEW = 5;
const WEEK_SECONDS = 604_800;
const DAY_MS = 86_400_000;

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
 * The tracked projects, whose lists a read of every project goes through one by one.
 * @param {DatabaseSync} db
 * @returns {AnswerFacts}
 */
export function trackedProjectFacts(db) {
  return { projects: countOf(db, "SELECT COUNT(*) FROM projects WHERE status = 'tracked'") };
}

/**
 * The live Sessions of one project, or of every tracked one.
 * @param {DatabaseSync} db
 * @param {{ projectId?: string }} scope
 * @returns {AnswerFacts}
 */
export function liveSessionFacts(db, { projectId }) {
  const live = "SELECT COUNT(*) FROM sessions WHERE voided_at IS NULL AND project_id";
  return {
    ...trackedProjectFacts(db),
    sessions:
      projectId === undefined
        ? countOf(db, `${live} IN (SELECT id FROM projects WHERE status = 'tracked')`)
        : countOf(db, `${live} = ?`, projectId),
  };
}

/**
 * The active Knowledge of a project. `countedKnowledge` is the same number once the project has as many as `window`,
 * the titles a candidate context reads, and 0 below it: only a full window needs to say how many it left out.
 * @param {DatabaseSync} db
 * @param {{ projectId: string, window?: number }} scope
 * @returns {AnswerFacts}
 */
export function activeKnowledgeFacts(db, { projectId, window = 0 }) {
  const knowledge = countOf(db, "SELECT COUNT(*) FROM knowledge WHERE project_id = ? AND status = 'active'", projectId);
  return { knowledge, countedKnowledge: knowledge >= window ? knowledge : 0 };
}

/**
 * The pending items of a project whose Session is live.
 * @param {DatabaseSync} db
 * @param {{ projectId: string }} scope
 * @returns {AnswerFacts}
 */
export function pendingItemFacts(db, { projectId }) {
  return {
    items: countOf(
      db,
      `SELECT COUNT(*) FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id AND s.voided_at IS NULL
        WHERE i.project_id = ? AND i.status = 'pending'`,
      projectId,
    ),
  };
}

/**
 * The stored versions of a Knowledge page.
 * @param {DatabaseSync} db
 * @param {string} pageId
 * @returns {AnswerFacts}
 */
export function pageVersionFacts(db, pageId) {
  return { versions: countOf(db, "SELECT COUNT(*) FROM knowledge_page_versions WHERE page_id = ?", pageId) };
}

/**
 * The events a Session recorded.
 * @param {DatabaseSync} db
 * @param {string} sessionId
 * @returns {AnswerFacts}
 */
export function sessionEventFacts(db, sessionId) {
  return { events: countOf(db, "SELECT COUNT(*) FROM work_events WHERE session_id = ?", sessionId) };
}

/**
 * What the totals of a timeline count: the live Sessions that completed in a range of days, those among them that did
 * not pass, the days that have one, and the Knowledge created in it. `dayProjects` are the lists it seeks, one per day
 * and project.
 * @param {DatabaseSync} db
 * @param {{ from: string, to: string, projectId?: string }} range
 * @returns {AnswerFacts}
 */
export function timelineTotalsFacts(db, { from, to, projectId }) {
  const projects = projectId === undefined ? trackedProjectFacts(db).projects : 1;
  const inScope =
    projectId === undefined ? "project_id IN (SELECT id FROM projects WHERE status = 'tracked')" : "project_id = ?3";
  const scope = projectId === undefined ? [from, to] : [from, to, projectId];
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  const sessions = /** @type {AnswerFacts} */ (
    /** @type {unknown} */ (
      db
        .prepare(
          `SELECT COUNT(*) AS sessions, COUNT(DISTINCT date(completed_at)) AS activeDays,
                  COUNT(*) FILTER (WHERE json_extract(verification_json, '$.status') IS NOT 'passed') AS unpassedSessions
             FROM sessions WHERE voided_at IS NULL AND date(completed_at) BETWEEN ?1 AND ?2 AND ${inScope}`,
        )
        .get(...scope)
    )
  );
  return {
    ...sessions,
    projects,
    days,
    dayProjects: days * projects,
    createdKnowledge: countOf(
      db,
      `SELECT COUNT(*) FROM knowledge WHERE date(created_at) BETWEEN ?1 AND ?2 AND ${inScope}`,
      ...scope,
    ),
  };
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
 * The live Sessions of a project that list one file under the name asked for, and those that only list another spelling
 * of it. The Sessions of many files are kept apart from the rest, each list newest first: `mergedSessions` are the ones
 * taken while both lists still had one, each a comparison of the two.
 * @param {DatabaseSync} db
 * @param {{ projectId: string, path: string }} file
 * @returns {AnswerFacts}
 */
export function fileSessionsFacts(db, { projectId, path }) {
  const rows = /** @type {Array<{ exact: number, broad: number }>} */ (
    /** @type {unknown} */ (
      db
        .prepare(
          `SELECT EXISTS (SELECT 1 FROM json_each(s.changed_files_json) file WHERE file.value = ?2) AS exact,
                  json_array_length(s.changed_files_json) > ${BROAD_CHANGE_FILES} AS broad
             FROM sessions s WHERE s.project_id = ?1 AND s.voided_at IS NULL
              AND EXISTS (SELECT 1 FROM json_each(s.changed_files_json) file WHERE lower(file.value) = lower(?2))
            ORDER BY s.completed_at DESC, s.walk_seq DESC`,
        )
        .all(projectId, path)
    )
  );
  const lists = rows.filter(({ exact }) => exact).map(({ broad }) => broad);
  return {
    sessions: lists.length,
    otherSpellings: rows.length - lists.length,
    mergedSessions: Math.min(lists.lastIndexOf(0), lists.lastIndexOf(1)) + 1,
  };
}

/**
 * The rules a file's history chooses from: the active Knowledge of the project whose `appliesTo` covers the file, those
 * that only name a file of the same name elsewhere, and the parts of the path each rule is sought by. A rule of the
 * synthetic data has one entry, a path or a folder with everything under it.
 * @param {DatabaseSync} db
 * @param {{ projectId: string, path: string }} file
 * @returns {AnswerFacts}
 */
function ruleFacts(db, { projectId, path }) {
  const parts = path.toLowerCase().split("/");
  const rules = `SELECT COUNT(DISTINCT k.id) FROM knowledge k, json_each(k.applies_to_json) entry
                  WHERE k.project_id = ? AND k.status = 'active' AND `;
  const covers = "lower(?) GLOB lower(entry.value)";
  const applicableRules = countOf(db, rules + covers, projectId, path);
  const named = countOf(
    db,
    `${rules}(${covers} OR lower('/' || entry.value) GLOB '*/' || ?)`,
    projectId,
    path,
    parts[parts.length - 1],
  );
  return { applicableRules, sameNameRules: named - applicableRules, pathParts: new Set(parts).size };
}

/**
 * What the history of one file counts: its live Sessions, how they were verified, those without a decision, those that
 * changed many files, their pending items, how the Sessions wrote the path and how many wrote it with a
 * capital letter, and the rules it chooses from.
 * @param {DatabaseSync} db
 * @param {{ projectId: string, path: string }} file
 * @returns {AnswerFacts}
 */
export function fileHistoryFacts(db, { projectId, path }) {
  const sessions = /** @type {AnswerFacts} */ (
    /** @type {unknown} */ (
      db
        .prepare(
          `SELECT COUNT(*) AS sessions,
                  COUNT(DISTINCT COALESCE(json_extract(s.verification_json, '$.status'), 'not_run')) AS statuses,
                  COUNT(*) FILTER (WHERE json_array_length(s.work_summary_json, '$.decisions') = 0) AS undecidedSessions,
                  COUNT(*) FILTER (WHERE json_array_length(s.changed_files_json) > ${BROAD_CHANGE_FILES}) AS broadSessions,
                  COALESCE(SUM((SELECT COUNT(*) FROM outstanding_items i
                    WHERE i.source_session_id = s.id AND i.status = 'pending')), 0) AS pendingItems,
                  COUNT(DISTINCT file.value) AS spellings,
                  COUNT(*) FILTER (WHERE file.value <> lower(file.value)) AS capitalSessions
             FROM sessions s JOIN json_each(s.changed_files_json) file ON lower(file.value) = lower(?2)
            WHERE s.project_id = ?1 AND s.voided_at IS NULL`,
        )
        .get(projectId, path)
    )
  );
  return { ...sessions, ...ruleFacts(db, { projectId, path }) };
}

/**
 * The rank of a file among the hotspots: most Sessions, then most failed, then the newest change, then the path and the
 * project. Negative when `a` is listed before `b`.
 * @param {RankedFile} a
 * @param {RankedFile} b
 */
function byRank(a, b) {
  return (
    b.sessions.length - a.sessions.length ||
    b.failed - a.failed ||
    compareText(b.last, a.last) ||
    compareText(a.path, b.path) ||
    compareText(a.project, b.project)
  );
}

/**
 * The order of two texts by their code units, as SQLite orders ASCII.
 * @param {string} a
 * @param {string} b
 */
const compareText = (a, b) => Number(a > b) - Number(a < b);

/**
 * The first `limit` files by rank, and how many files took the place of another on the way: the read takes the files by
 * project and path and keeps the best `limit` so far.
 * @param {RankedFile[]} files
 * @param {number} limit
 * @returns {{ listed: RankedFile[], rankChanges: number }}
 */
function topByRank(files, limit) {
  /** @type {RankedFile[]} */
  const listed = [];
  let rankChanges = 0;
  for (const file of files.toSorted((a, b) => compareText(a.project, b.project) || compareText(a.path, b.path))) {
    const full = listed.length === limit;
    if (full && byRank(listed[limit - 1], file) < 0) continue;
    if (full) {
      listed.pop();
      rankChanges += 1;
    }
    listed.push(file);
    listed.sort(byRank);
  }
  return { listed, rankChanges };
}

/**
 * What the hotspots of a range of days count: the Sessions, their changes (one Session, one file; those of a Session
 * that changed too many files are read and left out), the files they are in, and the first `limit` files with the
 * newest Sessions each shows.
 * @param {DatabaseSync} db
 * @param {{ from: string, to: string, limit: number }} range
 * @returns {AnswerFacts}
 */
export function hotspotFacts(db, { from, to, limit }) {
  const read =
    /** @type {Array<{ project: string, path: string, session: string, completed: string, status: string, broad: number }>} */ (
      /** @type {unknown} */ (
        db
          .prepare(
            `SELECT s.project_id AS project, lower(file.value) AS path, s.id AS session, s.completed_at AS completed,
                    COALESCE(json_extract(s.verification_json, '$.status'), 'not_run') AS status,
                    json_array_length(s.changed_files_json) > ${BROAD_CHANGE_FILES} AS broad
               FROM sessions s JOIN projects p ON p.id = s.project_id AND p.status = 'tracked',
                    json_each(s.changed_files_json) file
              WHERE s.voided_at IS NULL AND date(s.completed_at) BETWEEN ? AND ?
              ORDER BY s.completed_at DESC, s.walk_seq DESC`,
          )
          .all(from, to)
      )
    );
  const changes = read.filter(({ broad }) => !broad);
  const files = [...Map.groupBy(changes, ({ project, path }) => `${project} ${path}`).values()].map((group) => ({
    project: group[0].project,
    path: group[0].path,
    last: group[0].completed,
    failed: group.filter(({ status }) => status === "failed").length,
    sessions: group.map(({ session }) => session),
  }));
  const { listed, rankChanges } = topByRank(files, limit);
  const previews = listed.flatMap(({ sessions }) => sessions.slice(0, LISTED_FILE_PREVIEW));
  return {
    sessions: new Set(read.map(({ session }) => session)).size,
    changes: changes.length,
    leftOutChanges: read.length - changes.length,
    unpassedChanges: changes.filter(({ status }) => status !== "passed").length,
    files: files.length,
    projects: trackedProjectFacts(db).projects,
    listedFiles: listed.length,
    listedChanges: listed.reduce((sum, { sessions }) => sum + sessions.length, 0),
    rankChanges,
    previews: previews.length,
    shortFiles: listed.filter(({ sessions }) => sessions.length < LISTED_FILE_PREVIEW).length,
    previewedSessions: new Set(previews).size,
  };
}

/**
 * The Sessions whose stored text holds one word, live and voided: the substring comparison the search index stands in
 * for; and those of them in the weeks its first page of `limit` is read from.
 * @param {DatabaseSync} db
 * @param {{ word: string, limit: number }} query
 * @returns {AnswerFacts}
 */
export function textMatchFacts(db, { word, limit }) {
  const holds = (/** @type {string} */ text) => `instr(lower(${text}), ?1) > 0`;
  const matches = /** @type {TextMatch[]} */ (
    /** @type {unknown} */ (
      db
        .prepare(
          `SELECT CAST(strftime('%s', s.completed_at) AS INTEGER) / ${WEEK_SECONDS} AS week, s.completed_at AS completed,
                  s.walk_seq AS seq, s.voided_at IS NOT NULL AS voided
             FROM sessions s WHERE (${holds("s.title")} OR ${holds("s.summary")}
              OR EXISTS (SELECT 1 FROM json_tree(s.work_summary_json) line WHERE line.type = 'text' AND ${holds("line.value")})
              OR EXISTS (SELECT 1 FROM json_each(s.changed_files_json) file WHERE ${holds("file.value")})
              OR EXISTS (SELECT 1 FROM work_events e WHERE e.session_id = s.id AND ${holds("e.summary")}))
            ORDER BY week DESC, s.walk_seq DESC`,
        )
        .all(word)
    )
  );
  const live = matches.filter(({ voided }) => !voided);
  return {
    matches: live.length,
    voidedMatches: matches.length - live.length,
    ...firstPageFacts(matches, live, limit),
  };
}

/**
 * What the first page of a text search reads: the index gives the matches by week and then by number, so the week that
 * holds the last of the first `limit` is read whole, oldest number first, and the page keeps the newest `limit` so far.
 * `pageChanges` are the matches that took the place of another on the way.
 * @param {TextMatch[]} matches in the order of the index
 * @param {TextMatch[]} live those of them that are not voided
 * @param {number} limit
 * @returns {AnswerFacts}
 */
function firstPageFacts(matches, live, limit) {
  const oldestWeek = live[Math.min(limit, live.length) - 1]?.week ?? Infinity;
  const read = matches.filter(({ week }) => week >= oldestWeek);
  /** @type {TextMatch[]} */
  const page = [];
  let pageChanges = 0;
  const newestFirst = (/** @type {TextMatch} */ a, /** @type {TextMatch} */ b) =>
    compareText(b.completed, a.completed) || b.seq - a.seq;
  for (const match of read.filter(({ voided }) => !voided).toReversed()) {
    const full = page.length === limit;
    if (full && newestFirst(page[limit - 1], match) < 0) continue;
    if (full) {
      page.pop();
      pageChanges += 1;
    }
    page.push(match);
    page.sort(newestFirst);
  }
  const weekMatches = read.filter(({ voided }) => !voided).length;
  return { weekMatches, weekVoided: read.length - weekMatches, pageMatches: page.length, pageChanges };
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
    JOIN json_each(s.changed_files_json) file ON lower(file.value) = lower(own.value)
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
    /** @type {Array<{ id: string, project: string, a: string, b: string }>} */ (
      /** @type {unknown} */ (db.prepare(sql).all())
    ).flatMap(({ id, project, a, b }) =>
      [holds(a), holds(b)].filter((held) => held > 0).map((held) => ({ id, project, held })),
    );
  const tracked = "project_id IN (SELECT id FROM projects WHERE status = 'tracked')";
  const sessionTexts = textsOf(
    `SELECT id, project_id AS project, title AS a, summary AS b FROM sessions WHERE voided_at IS NULL AND ${tracked}`,
  );
  const knowledgeTexts = textsOf(
    `SELECT id, project_id AS project, title AS a, body AS b FROM knowledge WHERE status = 'active' AND ${tracked}`,
  );
  const texts = [...sessionTexts, ...knowledgeTexts];
  const knowledge = [...new Set(knowledgeTexts.map(({ id }) => id))];
  const wordMatches = texts.reduce((sum, { held }) => sum + held, 0);
  // One word is matched by the ranking itself; only several words are listed one by one, to say which text holds which.
  const listed = words.length > 1;
  return {
    sessionTexts: sessionTexts.length,
    knowledgeTexts: knowledgeTexts.length,
    wordMatches,
    words: words.length,
    listedMatches: listed ? wordMatches : 0,
    listedWords: listed ? words.length : 0,
    knowledge: knowledge.length,
    ...feedbackFacts(db, knowledge),
  };
}

/**
 * The feedback of a list of Knowledge: what still counts, what a person withdrew, and how many Knowledge have any that
 * counts.
 * @param {DatabaseSync} db
 * @param {string[]} ids
 * @returns {AnswerFacts}
 */
function feedbackFacts(db, ids) {
  return /** @type {AnswerFacts} */ (
    /** @type {unknown} */ (
      db
        .prepare(
          `SELECT COUNT(*) FILTER (WHERE reversed_at IS NULL) AS feedback,
                  COUNT(*) FILTER (WHERE reversed_at IS NULL AND kind = 'contradicted') AS contradictions,
                  COUNT(*) FILTER (WHERE reversed_at IS NOT NULL) AS withdrawnFeedback,
                  COUNT(DISTINCT knowledge_id) FILTER (WHERE reversed_at IS NULL) AS knowledgeWithFeedback
             FROM knowledge_feedback WHERE knowledge_id IN (SELECT value FROM json_each(?))`,
        )
        .get(JSON.stringify(ids))
    )
  );
}

/**
 * The stored copies of the raw texts that hold one of the words, one section each in the control data, and how many
 * different texts they are.
 * @param {DatabaseSync} db
 * @param {{ words: string[] }} query
 * @returns {AnswerFacts}
 */
export function rawCopyFacts(db, { words }) {
  return /** @type {AnswerFacts} */ (
    /** @type {unknown} */ (
      db
        .prepare(
          `SELECT COUNT(*) AS copies, COUNT(DISTINCT r.content) AS texts FROM raw_snapshots r
            WHERE EXISTS (SELECT 1 FROM json_each(?) word WHERE instr(r.content, word.value) > 0)`,
        )
        .get(JSON.stringify(words))
    )
  );
}

/**
 * The Sessions a recall shows whose raw text holds the word: the first `limit` of them.
 * @param {DatabaseSync} db
 * @param {{ word: string, limit: number }} query
 * @returns {AnswerFacts}
 */
export function shownRawFacts(db, { word, limit }) {
  const holding = countOf(db, "SELECT COUNT(DISTINCT session_id) FROM raw_snapshots WHERE instr(content, ?) > 0", word);
  return { shownDocuments: Math.min(limit, holding) };
}
