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
