/** Rules that pick the inputs of a case from any database. They read with SQL only and break ties by id, so two identical copies give the same input. */
const TRACKED_LIVE_SESSIONS = `FROM sessions s JOIN projects p ON p.id = s.project_id
  WHERE p.status = 'tracked' AND s.voided_at IS NULL`;

function monthRange(isoTimestamp) {
  const [year, month] = isoTimestamp.slice(0, 7).split("-").map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const pad = (value) => String(value).padStart(2, "0");
  return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(last)}` };
}

export function largestSessionProject(db) {
  return db
    .prepare(
      `SELECT p.id, p.root_path AS root FROM projects p
       JOIN sessions s ON s.project_id = p.id AND s.voided_at IS NULL
       WHERE p.status = 'tracked'
       GROUP BY p.id ORDER BY COUNT(*) DESC, p.id ASC LIMIT 1`,
    )
    .get();
}

/** The largest tracked project that a walk can read whole (more than one page of 20, at most 2,000 live Sessions). */
export function walkableSessionProject(db) {
  return db
    .prepare(
      `SELECT p.id FROM projects p
       JOIN sessions s ON s.project_id = p.id AND s.voided_at IS NULL
       WHERE p.status = 'tracked'
       GROUP BY p.id HAVING COUNT(*) BETWEEN 21 AND 2000 ORDER BY COUNT(*) DESC, p.id ASC LIMIT 1`,
    )
    .get();
}

export function largestKnowledgeProject(db) {
  return db
    .prepare(
      `SELECT p.id, p.root_path AS root FROM projects p
       JOIN knowledge k ON k.project_id = p.id AND k.status = 'active'
       WHERE p.status = 'tracked'
       GROUP BY p.id ORDER BY COUNT(*) DESC, p.id ASC LIMIT 1`,
    )
    .get();
}

export function projectWithMostPending(db) {
  return db
    .prepare(
      `SELECT p.id, p.root_path AS root, COUNT(*) AS pending FROM outstanding_items i
       JOIN sessions s ON s.id = i.source_session_id AND s.voided_at IS NULL
       JOIN projects p ON p.id = i.project_id AND p.status = 'tracked'
       WHERE i.status = 'pending'
       GROUP BY p.id ORDER BY pending DESC, p.id ASC LIMIT 1`,
    )
    .get();
}

/** The first row of the pending list in its documented order (newest source Session first). */
export function firstPendingItem(db, projectId) {
  return db
    .prepare(
      `SELECT i.id FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
       WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL
       ORDER BY s.completed_at DESC, i.source_session_id DESC, i.position ASC, i.id ASC LIMIT 1`,
    )
    .get(projectId)?.id;
}

export function mostVersionedPage(db) {
  return db
    .prepare(
      `SELECT pg.id, p.id AS projectId, p.root_path AS root FROM knowledge_pages pg
       JOIN projects p ON p.id = pg.project_id AND p.status = 'tracked'
       JOIN knowledge_page_versions v ON v.page_id = pg.id
       GROUP BY pg.id ORDER BY COUNT(*) DESC, pg.id ASC LIMIT 1`,
    )
    .get();
}

export function mostAuditedKnowledge(db) {
  return db
    .prepare(
      `SELECT a.knowledge_id AS id, p.id AS projectId, p.root_path AS root FROM knowledge_audit a
       JOIN projects p ON p.id = a.project_id AND p.status = 'tracked'
       GROUP BY a.knowledge_id ORDER BY COUNT(*) DESC, a.knowledge_id ASC LIMIT 1`,
    )
    .get();
}

/** The tracked project whose live Session count is closest to 50 (the default graph page), so a full walk stays short. */
export function graphProject(db) {
  return db
    .prepare(
      `SELECT p.id, p.root_path AS root FROM projects p
       JOIN sessions s ON s.project_id = p.id AND s.voided_at IS NULL
       WHERE p.status = 'tracked'
       GROUP BY p.id ORDER BY ABS(COUNT(*) - 50) ASC, p.id ASC LIMIT 1`,
    )
    .get();
}

/** The smallest project with more than 50 live Sessions (the per-project path window) and two files of its oldest Session. */
export function pathSearchInput(db) {
  const project = db
    .prepare(
      `SELECT p.id FROM projects p
       JOIN sessions s ON s.project_id = p.id AND s.voided_at IS NULL
       WHERE p.status = 'tracked'
       GROUP BY p.id HAVING COUNT(*) > 50 ORDER BY COUNT(*) ASC, p.id ASC LIMIT 1`,
    )
    .get();
  if (!project) return undefined;
  const oldest = db
    .prepare(
      `SELECT s.id FROM sessions s WHERE s.project_id = ? AND s.voided_at IS NULL AND json_valid(s.changed_files_json)
         AND json_type(s.changed_files_json) = 'array' AND json_array_length(s.changed_files_json) >= 2
       ORDER BY s.completed_at ASC, s.id ASC LIMIT 1`,
    )
    .get(project.id);
  if (!oldest) return undefined;
  const files = db
    .prepare(
      "SELECT DISTINCT f.value AS value FROM sessions s, json_each(s.changed_files_json) f WHERE s.id = ? ORDER BY f.key ASC LIMIT 2",
    )
    .all(oldest.id);
  if (files.length < 2) return undefined;
  return {
    projectId: project.id,
    from: `file:${project.id}:${files[0].value}`,
    to: `file:${project.id}:${files[1].value}`,
  };
}

/** The scale bench's pair: the largest project, and the last changed file of its newest Session that changed any file. */
export function projectToFileInput(db) {
  const project = largestSessionProject(db);
  if (!project) return undefined;
  const newest = db
    .prepare(
      `SELECT s.changed_files_json AS files FROM sessions s
       WHERE s.project_id = ? AND s.voided_at IS NULL AND json_valid(s.changed_files_json)
         AND json_type(s.changed_files_json) = 'array' AND json_array_length(s.changed_files_json) >= 1
       ORDER BY s.completed_at DESC, s.id DESC LIMIT 1`,
    )
    .get(project.id);
  if (!newest) return undefined;
  const files = JSON.parse(newest.files);
  const last = files[files.length - 1];
  return typeof last === "string"
    ? { projectId: project.id, from: `project:${project.id}`, to: `file:${project.id}:${last}` }
    : undefined;
}

export function newestSessionRange(db) {
  const row = db.prepare(`SELECT MAX(s.completed_at) AS at ${TRACKED_LIVE_SESSIONS}`).get();
  if (!row?.at) return undefined;
  return { ...monthRange(row.at), date: row.at.slice(0, 10), year: row.at.slice(0, 4) };
}

/** Text of the newest Session of the largest project, used as the task or query text. It stays inside the child process. */
export function newestSessionText(db) {
  const project = largestSessionProject(db);
  if (!project) return undefined;
  const row = db
    .prepare(
      `SELECT s.title, s.id FROM sessions s WHERE s.project_id = ? AND s.voided_at IS NULL
       ORDER BY s.completed_at DESC, s.id DESC LIMIT 1`,
    )
    .get(project.id);
  if (!row) return undefined;
  const words = row.title.split(/[^\p{L}]+/u).filter((word) => word.length >= 4);
  const longest = words.reduce((best, word) => (word.length > best.length ? word : best), "");
  return { projectId: project.id, root: project.root, title: row.title, word: longest || row.title, sessionId: row.id };
}

/** A path changed by the most Sessions of the project (hot) and one changed by exactly one Session (cold). */
export function fileHistoryPaths(db, projectId) {
  const rows = (having, order) =>
    db
      .prepare(
        `SELECT f.value AS path, COUNT(DISTINCT s.id) AS n FROM sessions s, json_each(s.changed_files_json) f
         WHERE s.project_id = ? AND s.voided_at IS NULL AND json_valid(s.changed_files_json) AND json_type(s.changed_files_json) = 'array'
         GROUP BY f.value ${having} ORDER BY ${order} LIMIT 1`,
      )
      .get(projectId);
  const hot = rows("", "n DESC, f.value ASC");
  const cold = rows("HAVING n = 1", "f.value ASC");
  return hot && cold ? { hot: hot.path, cold: cold.path } : undefined;
}

/**
 * The path of the oldest active Knowledge with a literal (non-glob) appliesTo entry in the largest Knowledge project,
 * preferring a path that at most 3 active Knowledge claim, so a display cap cannot hide the target.
 */
export function appliesToTarget(db) {
  const project = largestKnowledgeProject(db);
  if (!project) return undefined;
  const candidates = db
    .prepare(
      `SELECT k.id, j.value AS path FROM knowledge k, json_each(k.applies_to_json) j
       WHERE k.project_id = ? AND k.status = 'active' AND json_valid(k.applies_to_json)
         AND j.type = 'text' AND j.value NOT LIKE '%*%'
       ORDER BY k.updated_at ASC, k.id ASC, j.key ASC LIMIT 50`,
    )
    .all(project.id);
  const claims = db.prepare(
    `SELECT COUNT(*) AS n FROM knowledge k, json_each(k.applies_to_json) j
     WHERE k.project_id = ? AND k.status = 'active' AND json_valid(k.applies_to_json) AND j.value = ?`,
  );
  const row = candidates.find((candidate) => claims.get(project.id, candidate.path).n <= 3) ?? candidates[0];
  return row ? { projectId: project.id, root: project.root, path: row.path, knowledgeId: row.id } : undefined;
}

/** The oldest active Knowledge of the largest Knowledge project: its own text is the candidate that must be found as a duplicate. */
export function duplicateTarget(db) {
  const project = largestKnowledgeProject(db);
  if (!project) return undefined;
  const row = db
    .prepare(
      `SELECT k.id, k.kind, k.title, k.body FROM knowledge k
       WHERE k.project_id = ? AND k.status = 'active' ORDER BY k.updated_at ASC, k.id ASC LIMIT 1`,
    )
    .get(project.id);
  return row
    ? {
        projectId: project.id,
        root: project.root,
        knowledgeId: row.id,
        kind: row.kind,
        title: row.title,
        body: row.body,
      }
    : undefined;
}

export function relatedWorkSession(db) {
  const project = largestSessionProject(db);
  if (!project) return undefined;
  const row = db
    .prepare(
      `SELECT s.id FROM sessions s WHERE s.project_id = ? AND s.voided_at IS NULL AND json_valid(s.changed_files_json)
         AND json_type(s.changed_files_json) = 'array' AND json_array_length(s.changed_files_json) > 0
       ORDER BY s.completed_at DESC, s.id DESC LIMIT 1`,
    )
    .get(project.id);
  return row ? { sessionId: row.id } : undefined;
}

/** The calendar month of the newest live Session of one project (so a filtered list has rows in the project it asks about). */
export function projectSessionRange(db, projectId) {
  const row = db
    .prepare("SELECT MAX(completed_at) AS at FROM sessions WHERE project_id = ? AND voided_at IS NULL")
    .get(projectId);
  return row?.at ? monthRange(row.at) : undefined;
}

/** The first tracked Session with at least two reviewed decisions, with its decisions in summary order (#661). */
export function reviewedDecisionSession(db) {
  const session = db
    .prepare(
      `SELECT d.session_id AS id FROM session_decisions d
       JOIN sessions s ON s.id = d.session_id AND s.voided_at IS NULL
       JOIN projects p ON p.id = s.project_id AND p.status = 'tracked'
       WHERE d.reviewed_at IS NOT NULL
       GROUP BY d.session_id HAVING COUNT(*) >= 2 ORDER BY d.session_id ASC LIMIT 1`,
    )
    .get();
  if (!session) return undefined;
  const decisions = db
    .prepare("SELECT text, origin, reviewed_at FROM session_decisions WHERE session_id = ? ORDER BY position ASC")
    .all(session.id)
    .map((row) => ({ text: row.text, origin: row.origin, reviewed: row.reviewed_at !== null }));
  return { sessionId: session.id, decisions };
}

/** A Knowledge item an Agent review confirmed and nobody overturned, with that confirmation's feedback row (#662). */
export function agentConfirmedKnowledge(db) {
  const item = db
    .prepare(
      `SELECT i.item_id AS knowledgeId, p.id AS projectId, p.root_path AS root FROM agent_review_request_items i
       JOIN projects p ON p.id = i.project_id AND p.status = 'tracked'
       JOIN knowledge k ON k.id = i.item_id AND k.status = 'active'
       WHERE i.item_kind = 'knowledge' AND i.verdict = 'confirm' AND i.outcome = 'applied' AND i.overturned_at IS NULL
       ORDER BY i.decided_at ASC, i.id ASC LIMIT 1`,
    )
    .get();
  if (!item) return undefined;
  const confirmation = db
    .prepare(
      `SELECT id FROM knowledge_feedback WHERE knowledge_id = ? AND kind = 'manual_confirm'
       ORDER BY occurred_at DESC, rowid DESC LIMIT 1`,
    )
    .get(item.knowledgeId);
  return confirmation ? { ...item, confirmationId: confirmation.id } : undefined;
}

/** A Session link in the tracked project with the fewest Sessions, so exporting the project stays cheap (#662). */
export function cheapestSessionLink(db) {
  return db
    .prepare(
      `SELECT l.id AS linkId, l.session_id AS sessionId, l.related_session_id AS relatedSessionId, p.id AS projectId
       FROM session_links l
       JOIN sessions s ON s.id = l.session_id
       JOIN projects p ON p.id = s.project_id AND p.status = 'tracked'
       ORDER BY (SELECT COUNT(*) FROM sessions c WHERE c.project_id = p.id) ASC, l.id ASC LIMIT 1`,
    )
    .get();
}

/** The report with the most saved presentation revisions. */
export function mostRevisedReport(db) {
  return db
    .prepare(
      `SELECT summary_id AS id FROM report_presentations
       GROUP BY summary_id ORDER BY COUNT(*) DESC, summary_id ASC LIMIT 1`,
    )
    .get();
}

/**
 * The Knowledge page with the smallest id among the tracked projects', with the project root that names it. Page ids are
 * random UUIDs, so which page this is depends on the seed of the ids: a tier's data is a function of its seed alone (run.mjs).
 */
export function knowledgePageTarget(db) {
  return db
    .prepare(
      `SELECT p.root_path AS root, pg.slug FROM knowledge_pages pg
       JOIN projects p ON p.id = pg.project_id AND p.status = 'tracked'
       ORDER BY pg.id ASC LIMIT 1`,
    )
    .get();
}

/** The newest saved presentation revision of the most revised report. */
export function newestPresentation(db) {
  const report = mostRevisedReport(db);
  if (!report) return undefined;
  const row = db
    .prepare("SELECT MAX(revision) AS revision FROM report_presentations WHERE summary_id = ?")
    .get(report.id);
  return row?.revision ? { summaryId: report.id, revision: row.revision } : undefined;
}

/** The changed files of the live Sessions of one project, each path with the number of Sessions that changed it. */
const PROJECT_PATH_USE = `SELECT f.value AS path, COUNT(DISTINCT s.id) AS n
  FROM sessions s, json_each(s.changed_files_json) f
  WHERE s.project_id = ? AND s.voided_at IS NULL AND json_valid(s.changed_files_json)
    AND json_type(s.changed_files_json) = 'array' AND f.type = 'text'
  GROUP BY f.value ORDER BY n DESC, f.value ASC`;

function pathUseOfLargestProject(db) {
  const project = largestSessionProject(db);
  return project ? { project, uses: db.prepare(PROJECT_PATH_USE).all(project.id) } : undefined;
}

function basenameOf(path) {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The path the most Sessions of the largest project changed. */
export function hotPathTarget(db) {
  const read = pathUseOfLargestProject(db);
  const hot = read?.uses[0];
  return hot ? { projectId: read.project.id, root: read.project.root, path: hot.path } : undefined;
}

/**
 * A path 1 to 3 Sessions changed whose file name is the most used one that has such a path, and that other Sessions
 * changed under another path: a read that takes candidates by file name alone answers more than this path's Sessions.
 * Nothing when the project has no such name.
 */
export function coldPathHotBasenameTarget(db) {
  const project = largestSessionProject(db);
  if (!project) return undefined;
  const names = new Map();
  const changed = db
    .prepare(
      `SELECT s.id AS session, f.value AS path FROM sessions s, json_each(s.changed_files_json) f
       WHERE s.project_id = ? AND s.voided_at IS NULL AND json_valid(s.changed_files_json)
         AND json_type(s.changed_files_json) = 'array' AND f.type = 'text'`,
    )
    .all(project.id);
  for (const { session, path } of changed) {
    const name = basenameOf(path);
    const entry = names.get(name) ?? { sessions: new Set(), paths: new Map() };
    entry.sessions.add(session);
    entry.paths.set(path, (entry.paths.get(path) ?? new Set()).add(session));
    names.set(name, entry);
  }
  const byText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
  const ordered = [...names].sort(
    ([leftName, left], [rightName, right]) => right.sessions.size - left.sessions.size || byText(leftName, rightName),
  );
  for (const [, { sessions, paths }] of ordered) {
    const path = [...paths]
      .filter(([, users]) => users.size <= 3 && users.size < sessions.size)
      .map(([candidate]) => candidate)
      .sort(byText)[0];
    if (path !== undefined) return { projectId: project.id, root: project.root, path };
  }
  return undefined;
}

/**
 * The second and third segments of the most used path that has at least four: a directory in the middle of stored paths,
 * which neither equals one nor ends one. Nothing when no path is that deep.
 */
export function middleDirectoryTarget(db) {
  const read = pathUseOfLargestProject(db);
  if (!read) return undefined;
  const deep = read.uses.find((use) => use.path.split("/").length >= 4);
  return deep
    ? { projectId: read.project.id, root: read.project.root, path: deep.path.split("/").slice(1, 3).join("/") }
    : undefined;
}

/** The most used path written longer than it is stored (`repo/` in front): only the reverse suffix matches it. */
export function longerQueryTarget(db) {
  const hot = hotPathTarget(db);
  return hot ? { ...hot, path: `repo/${hot.path}` } : undefined;
}

/**
 * The most used path and one word of a Session title of the same project that did not change it: the word the fewest
 * titles hold (ties by the word), so most Sessions the path finds are not found by the text.
 */
export function pathAndTextTarget(db) {
  const hot = hotPathTarget(db);
  if (!hot) return undefined;
  const other = db
    .prepare(
      `SELECT s.title FROM sessions s WHERE s.project_id = ? AND s.voided_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(s.changed_files_json)
           THEN s.changed_files_json ELSE '[]' END) f WHERE f.value = ?)
       ORDER BY s.completed_at DESC, s.id DESC LIMIT 1`,
    )
    .get(hot.projectId, hot.path);
  const words = other?.title.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const holders = db.prepare(
    "SELECT COUNT(*) AS n FROM sessions WHERE project_id = ? AND voided_at IS NULL AND instr(lower(title), ?) > 0",
  );
  const [rarest] = [...new Set(words)]
    .map((word) => ({ word, n: holders.get(hot.projectId, word).n }))
    .sort((left, right) => left.n - right.n || (left.word < right.word ? -1 : 1));
  return rarest ? { ...hot, word: rarest.word } : undefined;
}

/**
 * The two paths getContext is asked about together: the most used one, and the middle directory of the most used path
 * that is in another directory. The directory does not hold the first path, so leaving it out changes the order.
 */
export function contextPathsTarget(db) {
  const read = pathUseOfLargestProject(db);
  const hot = hotPathTarget(db);
  if (!read || !hot) return undefined;
  const held = `/${hot.path}/`;
  const other = read.uses
    .map((use) => use.path.split("/"))
    .filter((segments) => segments.length >= 4)
    .map((segments) => segments.slice(1, 3).join("/"))
    .find((directory) => !held.includes(`/${directory}/`));
  return other ? { ...hot, directory: other, matching: sessionsMatching(db, hot, [hot.path, other]) } : undefined;
}

/**
 * How many live Sessions of the project changed a file one of the paths names: the same path, a longer or shorter one
 * with the same end, or a file under it as a folder (docs/mcp-tools.md, `work_recall`: `paths`).
 */
export function sessionsMatching(db, { projectId }, paths) {
  return db
    .prepare(
      `SELECT COUNT(DISTINCT s.id) AS n
       FROM sessions s, json_each(s.changed_files_json) f, json_each(?) wanted
       WHERE s.project_id = ? AND s.voided_at IS NULL
         AND ('/' || f.value LIKE '%/' || wanted.value OR '/' || wanted.value LIKE '%/' || f.value
              OR instr('/' || f.value, '/' || wanted.value || '/') > 0)`,
    )
    .get(JSON.stringify(paths), projectId).n;
}
