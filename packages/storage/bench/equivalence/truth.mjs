/**
 * What the data says, computed from the tables with plain SQL (a read-only handle) and no store code.
 * Each function takes the case input and returns a projection with the same ids as the case's own projection.
 */
import { taskContextTruth } from "./context-truth.mjs";
import {
  CANDIDATE_WAITS_SQL,
  agentReviewTruth,
  attentionTruth,
  compactKnowledgeTruth,
  foundKnowledgeTruth,
  groupedAttentionTruth,
  knowledgeListTruth,
  unfocusedContextTruth,
} from "./waiting-truth.mjs";

/** The store's own day bounds (hotspot-repository.ts), computed here so the truth does not import the code it checks. */
function localDayStartIso(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return undefined;
  const start = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(start.getTime()) ? undefined : start.toISOString();
}

function nextCalendarDate(date) {
  const parsed = Date.parse(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed)) return `${date}\uffff`;
  const next = new Date(parsed + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return localDayStartIso(next) ?? next;
}

const GRAPH_NODE_KINDS = ["project", "session", "file"];
const GRAPH_EDGE_KINDS = ["contains", "changed_file", "session_link"];
const HOTSPOT_LIMIT = 20;

function liveSessions(db, projectId) {
  return db
    .prepare("SELECT id, changed_files_json FROM sessions WHERE project_id = ? AND voided_at IS NULL ORDER BY id ASC")
    .all(projectId);
}

function changedFiles(json) {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

function graphTruth(db, input) {
  const sessions = liveSessions(db, input.projectId);
  const nodes = new Set([`n:project:${input.projectId}`]);
  const edges = new Set();
  const live = new Set(sessions.map((session) => session.id));
  for (const session of sessions) {
    nodes.add(`n:session:${session.id}`);
    edges.add(`e:contains|project:${input.projectId}|session:${session.id}`);
    for (const file of new Set(changedFiles(session.changed_files_json))) {
      nodes.add(`n:file:${input.projectId}:${file}`);
      edges.add(`e:changed_file|session:${session.id}|file:${input.projectId}:${file}`);
    }
  }
  for (const link of db.prepare("SELECT session_id, related_session_id FROM session_links").all()) {
    if (live.has(link.session_id) && live.has(link.related_session_id))
      edges.add(`e:session_link|session:${link.related_session_id}|session:${link.session_id}`);
  }
  return { ids: [...nodes, ...edges] };
}

function graphPathTruth(db, input) {
  const sessions = liveSessions(db, input.projectId);
  const files = new Set();
  for (const session of sessions)
    for (const file of changedFiles(session.changed_files_json)) files.add(`file:${input.projectId}:${file}`);
  return { ids: files.has(input.from) && files.has(input.to) ? [`path:${input.from}|${input.to}`] : [] };
}

function hotspotTruth(groupBy) {
  return (db, input) => {
    const filters = [];
    const parameters = [];
    if (input.from) {
      filters.push("s.completed_at >= ?");
      parameters.push(localDayStartIso(input.from) ?? input.from);
    }
    if (input.to) {
      filters.push("s.completed_at < ?");
      parameters.push(nextCalendarDate(input.to));
    }
    const rows = db
      .prepare(
        `SELECT p.id AS projectId, s.id AS sessionId, s.completed_at AS completedAt, s.changed_files_json AS files,
                COALESCE(json_extract(s.verification_json, '$.status'), 'not_supplied') AS status
         FROM sessions s JOIN projects p ON p.id = s.project_id
         WHERE p.status = 'tracked' AND s.voided_at IS NULL
           ${filters.map((filter) => `AND ${filter}`).join(" ")}`,
      )
      .all(...parameters)
      .flatMap(({ files, ...session }) => changedFiles(files).map((path) => ({ ...session, path })));
    const groups = new Map();
    const seen = new Set();
    for (const row of rows) {
      const slash = row.path.lastIndexOf("/");
      const key = groupBy === "directory" ? (slash > 0 ? row.path.slice(0, slash).replace(/\/+$/, "") : ".") : row.path;
      const id = `${row.projectId}\n${key}`;
      if (seen.has(`${id}\n${row.sessionId}`)) continue;
      seen.add(`${id}\n${row.sessionId}`);
      const group = groups.get(id) ?? {
        id,
        projectId: row.projectId,
        path: key,
        count: 0,
        failed: 0,
        notRun: 0,
        last: "",
      };
      group.count += 1;
      group.failed += row.status === "failed" ? 1 : 0;
      group.notRun += row.status === "not_run" ? 1 : 0;
      if (row.completedAt > group.last) group.last = row.completedAt;
      groups.set(id, group);
    }
    const compare = (a, b) =>
      b.count - a.count ||
      b.failed - a.failed ||
      (a.last < b.last ? 1 : a.last > b.last ? -1 : 0) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0);
    const top = [...groups.values()].sort(compare).slice(0, HOTSPOT_LIMIT);
    return {
      ids: top.map((group) => `${group.projectId}\n${group.path.toLowerCase()}`),
      groups: top.map((group) => `${group.count}|${group.failed}|${group.notRun}|${group.last}`),
    };
  };
}

/** Candidates of tracked projects in one status, newest first by the list's own time and then the larger ID. */
function candidateTruth(status, time) {
  return (db) => {
    const ids = db
      .prepare(
        `SELECT c.id FROM knowledge_candidates c JOIN projects p ON p.id = c.project_id
         WHERE p.status = 'tracked' AND c.status = ? AND (c.status <> 'proposed' OR ${CANDIDATE_WAITS_SQL})
         ORDER BY ${time} DESC, c.id DESC`,
      )
      .all(status)
      .map((row) => row.id);
    return { ids, facts: { total: ids.length } };
  };
}

/** Two confirmations of one Knowledge at one time project to one id; the nth copy gets `#n`, so each counts once. */
export function numbered(ids) {
  const seen = new Map();
  return ids.map((id) => {
    const count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    return count === 1 ? id : `${id}#${count}`;
  });
}

/** Sessions that overlap the range, Knowledge events inside it and links between two of those Sessions (base schema). */
function timelineTruth(db, input) {
  const start = localDayStartIso(input.from) ?? input.from;
  const end = nextCalendarDate(input.to);
  const tracked = "SELECT id FROM projects WHERE status = 'tracked'";
  const sessions = db
    .prepare(
      `SELECT id FROM sessions WHERE voided_at IS NULL AND project_id IN (${tracked})
         AND completed_at >= ? AND COALESCE(started_at, completed_at) < ?`,
    )
    .all(start, end)
    .map((row) => row.id);
  const events = db
    .prepare(
      `SELECT k.id AS knowledge_id, 'created' AS kind, k.created_at AS at, k.session_id FROM knowledge k
       WHERE k.project_id IN (${tracked}) AND k.created_at >= ? AND k.created_at < ?
       UNION ALL
       SELECT k.id, CASE WHEN f.kind = 'contradicted' THEN 'contradicted' ELSE 'confirmed' END, f.occurred_at, f.session_id
       FROM knowledge_feedback f JOIN knowledge k ON k.id = f.knowledge_id
       WHERE f.project_id IN (${tracked}) AND f.occurred_at >= ? AND f.occurred_at < ?
       UNION ALL
       SELECT old.id, 'superseded', replacement.created_at, NULL
       FROM knowledge replacement JOIN knowledge old ON old.id = replacement.supersedes_id
       WHERE replacement.project_id IN (${tracked}) AND replacement.created_at >= ? AND replacement.created_at < ?`,
    )
    .all(start, end, start, end, start, end)
    .map((row) => `k:${row.knowledge_id}|${row.kind}|${row.at}|${row.session_id ?? ""}`);
  const inRange = new Set(sessions);
  const links = db
    .prepare("SELECT session_id, related_session_id FROM session_links")
    .all()
    .filter((row) => inRange.has(row.session_id) && inRange.has(row.related_session_id))
    .map((row) => `l:${row.session_id}|${row.related_session_id}`);
  return { ids: numbered([...sessions.map((id) => `s:${id}`), ...events, ...links]) };
}

const target = (db, input) => ({ ids: [input.knowledgeId] });

/** The question is a path the target names itself, and at most two others do: it is listed, and a path match is certain. */
const targetByPath = (db, input) => ({ ...target(db, input), facts: { knowledgeConfidence: 2 } });

/** How many records the compact list is asked for (cases.mjs). */
export const COMPACT_LIMIT = 20;

export const TRUTH = {
  "knowledgePage.versions": (db, input) => {
    const ids = db
      .prepare("SELECT id FROM knowledge_page_versions WHERE page_id = ? ORDER BY version ASC")
      .all(input.pageId)
      .map((row) => row.id);
    return { ids, facts: { versionCount: ids.length } };
  },
  "report.presentationHistory": (db, input) => {
    const rows = db
      .prepare("SELECT revision FROM report_presentations WHERE summary_id = ? ORDER BY revision DESC")
      .all(input.summaryId);
    return { ids: rows.map((row) => String(row.revision)), facts: { revision: rows[0]?.revision ?? 0 } };
  },
  // The fixture is written by the base build, which has no audit sequence: the order of the writes is the rowid, which
  // is what migration 47 numbers the steps from.
  "knowledge.history": (db, input) => {
    const audit = db
      .prepare("SELECT id FROM knowledge_audit WHERE knowledge_id = ? ORDER BY occurred_at DESC, rowid DESC")
      .all(input.knowledgeId);
    const feedback = db
      .prepare("SELECT id FROM knowledge_feedback WHERE knowledge_id = ? ORDER BY occurred_at DESC, id DESC")
      .all(input.knowledgeId);
    const { ids: marked } = foundKnowledgeTruth(db, input);
    return {
      ids: [...audit.map((row) => `a:${row.id}`), ...feedback.map((row) => `f:${row.id}`), ...marked.slice(1)],
    };
  },
  // The newest applied, not overturned verdict per Knowledge that still exists, latest first.
  "agentReview.reviewedKnowledge": (db) => {
    const ids = db
      .prepare(
        `SELECT i.item_id FROM agent_review_request_items i JOIN projects p ON p.id = i.project_id
         WHERE p.status = 'tracked' AND i.item_kind = 'knowledge' AND i.outcome = 'applied' AND i.overturned_at IS NULL
           AND EXISTS (SELECT 1 FROM knowledge k WHERE k.id = i.item_id AND k.project_id = i.project_id)
           AND NOT EXISTS (
             SELECT 1 FROM agent_review_request_items later
             WHERE later.project_id = i.project_id AND later.item_kind = 'knowledge' AND later.item_id = i.item_id
               AND later.outcome = 'applied' AND later.overturned_at IS NULL
               AND (later.decided_at > i.decided_at OR (later.decided_at = i.decided_at AND later.id > i.id)))
         ORDER BY i.decided_at DESC, i.id DESC`,
      )
      .all()
      .map((row) => row.item_id);
    return { ids, facts: { total: ids.length } };
  },
  "knowledge.list": knowledgeListTruth,
  searchKnowledgeCompactForAgent: (db, input) => compactKnowledgeTruth(db, input, COMPACT_LIMIT),
  attention: attentionTruth,
  "attention (grouped)": groupedAttentionTruth,
  "agentReview.pending": agentReviewTruth,
  "getContext (no focus)": unfocusedContextTruth,
  "getContext (task)": taskContextTruth,
  "getContext (task, a week after the last candidate request)": taskContextTruth,
  timeline: timelineTruth,
  "timeline (window)": timelineTruth,
  "candidates.pending": candidateTruth("proposed", "c.created_at"),
  "candidates.rejected": candidateTruth("rejected", "c.decided_at"),
  "graph (first page to last page)": graphTruth,
  "graph (path search)": graphPathTruth,
  "sessions.walk (sort key updated)": (db, input) => ({ ids: liveSessions(db, input.projectId).map((row) => row.id) }),
  "hotspots (all time)": hotspotTruth("path"),
  "hotspots (date range)": hotspotTruth("path"),
  "hotspots (directory)": hotspotTruth("directory"),
  "knowledge.appliesTo (file history)": target,
  "knowledge.appliesTo (recall)": targetByPath,
  "knowledge.appliesTo (getContext)": (db, input) => ({ ...targetByPath(db, input), covers: ["target"] }),
  "knowledge.appliesTo (search)": foundKnowledgeTruth,
  "candidates.overlap": target,
  "outstanding.selectAll": (db, input) => ({
    ids: db
      .prepare(
        `SELECT i.id FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
         WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL AND i.id <> ? ORDER BY i.id ASC`,
      )
      .all(input.projectId, input.injectedId)
      .map((row) => row.id),
    facts: { injected: 1 },
  }),
  "decisions.rewrite": (db, input) => ({ ids: reviewedDecisionIds(db, input.sessionId) }),
  "feedback.withdrawThenImport": (db, input) => ({
    ids: confirmationIds(db, input.knowledgeId, "").filter((id) => id !== input.confirmationId),
  }),
  "links.removeThenImport": (db, input) => ({
    ids: linkIds(db, input.sessionId, "").filter((id) => id !== input.linkId),
  }),
};

/** Decision rows that carry a person's or an Agent's review; the columns exist in every schema the harness opens. */
export function reviewedDecisionIds(db, sessionId) {
  return db
    .prepare(
      `SELECT id FROM session_decisions
       WHERE session_id = ? AND (reviewed_at IS NOT NULL OR knowledge_id IS NOT NULL OR review_request_id IS NOT NULL)
       ORDER BY id ASC`,
    )
    .all(sessionId)
    .map((row) => row.id);
}

/** `live` is the branch's kept-state condition, or "" where the column does not exist (base and the truth copy). */
export function confirmationIds(db, knowledgeId, live) {
  return db
    .prepare(
      `SELECT id FROM knowledge_feedback WHERE knowledge_id = ? AND kind <> 'contradicted' ${live} ORDER BY id ASC`,
    )
    .all(knowledgeId)
    .map((row) => row.id);
}

export function linkIds(db, sessionId, live) {
  return db
    .prepare(`SELECT id FROM session_links WHERE (session_id = ? OR related_session_id = ?) ${live} ORDER BY id ASC`)
    .all(sessionId, sessionId)
    .map((row) => row.id);
}

export { GRAPH_EDGE_KINDS, GRAPH_NODE_KINDS };
