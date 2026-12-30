/*
 * The lists that answer a page and an exact total: what each counts, from the tables a person's writes fill, and the
 * shapes it is asked in (lib/answer-shapes.mjs).
 */
import { TRACKED, countOf, oncePerState } from "../answer-facts.mjs";

/**
 * @typedef {import("node:sqlite").DatabaseSync} DatabaseSync
 * @typedef {import("../answer-facts.mjs").AnswerFacts} AnswerFacts
 * @typedef {import("../answer-shapes.mjs").Store} Store
 * @typedef {import("../answer-shapes.mjs").ScaleRefs} ScaleRefs
 * @typedef {import("../answer-shapes.mjs").AnswerControls} AnswerControls
 * @typedef {import("../answer-shapes.mjs").AnswerRead} AnswerRead
 * @typedef {import("../answer-shapes.mjs").AnswerShape} AnswerShape
 */

const PAGE = 20;
/** The newest Sessions the dashboard shows. */
const DASHBOARD_SESSIONS = 5;
/** The waiting requests a listed Knowledge page shows at most; it counts them all. */
const REQUESTS_SHOWN = 10;
const WAITING = `FROM knowledge_page_update_requests WHERE answered_by IS NULL AND project_id IN ${TRACKED}`;

/**
 * What the lists of one project count.
 * @param {DatabaseSync} db
 * @param {string} projectId
 * @returns {AnswerFacts}
 */
export function projectFacts(db, projectId) {
  return {
    sessions: countOf(db, "SELECT COUNT(*) FROM sessions WHERE project_id = ? AND voided_at IS NULL", projectId),
    knowledge: countOf(db, "SELECT COUNT(*) FROM knowledge WHERE project_id = ? AND status = 'active'", projectId),
    pendingItems: countOf(
      db,
      `SELECT COUNT(*) FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
        WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL`,
      projectId,
    ),
  };
}

/** The texts of a Knowledge a search compares, in its order: it stops at the first that holds the word. */
const KNOWLEDGE_TEXTS = ["title", "body", "tags_json", "references_json", "applies_to_json"];

/**
 * What the exact total beside the first `limit` Knowledge that hold a word counts: nothing when they are all of them.
 * @param {DatabaseSync} db
 * @param {{ projectId: string, word: string, limit: number }} search
 * @returns {AnswerFacts}
 */
export function knowledgeSearchFacts(db, { projectId, word, limit }) {
  const searched = db
    .prepare(`SELECT ${KNOWLEDGE_TEXTS.join(", ")} FROM knowledge WHERE project_id = ? AND status = 'active'`)
    .all(projectId)
    .map((texts) => KNOWLEDGE_TEXTS.findIndex((name) => String(texts[name]).toLowerCase().includes(word)));
  const matches = searched.filter((found) => found >= 0).length;
  if (matches <= limit) return { searchedKnowledge: 0, comparedTexts: 0, matches: 0 };
  return {
    searchedKnowledge: searched.length,
    comparedTexts: searched.reduce((sum, found) => sum + (found >= 0 ? found + 1 : KNOWLEDGE_TEXTS.length), 0),
    matches,
  };
}

/**
 * What the lists over every tracked project count.
 * @param {DatabaseSync} db
 * @returns {AnswerFacts}
 */
export function storeFacts(db) {
  const ofState = `FROM sessions WHERE project_id IN ${TRACKED} AND voided_at IS`;
  const sessions = countOf(db, `SELECT COUNT(*) ${ofState} NULL`);
  return {
    projects: countOf(db, `SELECT COUNT(*) FROM ${TRACKED}`),
    sessions,
    listedSessions: Math.min(PAGE, sessions),
    newestSessions: Math.min(DASHBOARD_SESSIONS + 1, sessions),
    projectsWithSessions: countOf(db, `SELECT COUNT(DISTINCT project_id) ${ofState} NULL`),
    projectsWithVoided: countOf(db, `SELECT COUNT(DISTINCT project_id) ${ofState} NOT NULL`),
    listedVoided: Math.min(PAGE + 1, countOf(db, `SELECT COUNT(*) ${ofState} NOT NULL`)),
    audits: countOf(db, `SELECT COUNT(*) FROM agent_read_audit WHERE project_id IS NULL OR project_id IN ${TRACKED}`),
    pages: countOf(db, `SELECT COUNT(*) FROM knowledge_pages WHERE project_id IN ${TRACKED}`),
    waitingRequests: countOf(db, `SELECT COUNT(*) ${WAITING}`),
    requestedPages: countOf(db, `SELECT COUNT(DISTINCT page_id) ${WAITING}`),
    listedRequests: countOf(
      db,
      `SELECT COALESCE(SUM(MIN(waiting, ${REQUESTS_SHOWN})), 0)
         FROM (SELECT COUNT(*) AS waiting ${WAITING} GROUP BY page_id)`,
    ),
    citedSessions: countOf(
      db,
      `SELECT COUNT(DISTINCT cited.value)
         FROM knowledge_pages p, json_each(p.sections_json) section, json_each(section.value, '$.sourceSessionIds') cited
        WHERE p.project_id IN ${TRACKED}`,
    ),
  };
}

/** @param {Store} store @param {string} projectId @param {number} [page] @returns {AnswerRead} */
const sessionList = (store, projectId, page = 1) => ({
  read: () => store.listSessionsPage({ projectId, trackedOnly: true, page, pageSize: PAGE }),
  facts: () => projectFacts(store.databaseHandle, projectId),
  answered: ({ pageInfo }) => ({ sessions: pageInfo.total }),
});

/** @param {Store} store @param {string} projectId @returns {AnswerRead} */
const knowledgeList = (store, projectId) => ({
  read: () => store.searchKnowledge({ projectId, page: 1, pageSize: PAGE }),
  facts: () => projectFacts(store.databaseHandle, projectId),
  answered: ({ pageInfo }) => ({ knowledge: pageInfo.total }),
});

/**
 * An Agent's search of a project's Knowledge for one word, its first page.
 * @param {Store} store
 * @param {string} projectId
 * @param {string} word
 * @returns {AnswerRead}
 */
const knowledgeSearch = (store, projectId, word) => ({
  read: () => store.searchKnowledgeCompactForAgent({ projectId, query: word, limit: PAGE }),
  facts: () => knowledgeSearchFacts(store.databaseHandle, { projectId, word, limit: PAGE }),
  answered: ({ items, total = 0 }) => ({ matches: total === items.length ? 0 : total }),
});

/** @param {Store} store @param {string} projectId @returns {AnswerRead} */
const pendingList = (store, projectId) => ({
  read: () => store.listOutstandingItems({ projectId, status: "pending", page: 1, pageSize: PAGE }),
  facts: () => projectFacts(store.databaseHandle, projectId),
  answered: ({ pageInfo }) => ({ pendingItems: pageInfo.total }),
});

/** @param {Store} store @param {string} sessionId @returns {AnswerRead} */
const sessionDetail = (store, sessionId) => ({
  read: () => store.getSessionDetail(sessionId),
  facts: () => ({
    events: countOf(store.databaseHandle, "SELECT COUNT(*) FROM work_events WHERE session_id = ?", sessionId),
    eventBytes: countOf(
      store.databaseHandle,
      `SELECT COALESCE(SUM(octet_length(id) + octet_length(session_id) + octet_length(type) + octet_length(summary)
                         + COALESCE(octet_length(details_json), 0) + octet_length(occurred_at)), 0)
         FROM work_events WHERE session_id = ?`,
      sessionId,
    ),
    files: countOf(
      store.databaseHandle,
      "SELECT json_array_length(changed_files_json) FROM sessions WHERE id = ?",
      sessionId,
    ),
  }),
  answered: ({ events, session }) => ({ events: events.length, files: session.changedFiles.length }),
});

/** @param {Store} store @param {string} pageId @returns {AnswerRead} */
const versionCount = (store, pageId) => ({
  read: () => store.countKnowledgePageVersions(pageId),
  facts: () => ({
    versions: countOf(store.databaseHandle, "SELECT COUNT(*) FROM knowledge_page_versions WHERE page_id = ?", pageId),
  }),
  answered: (result) => ({ versions: result.versionCount }),
});

/**
 * The lists over every tracked project. Which projects are tracked is what gives them another shape.
 * @param {Store} store
 * @returns {Record<string, AnswerRead>}
 */
export function storeListReads(store) {
  const facts = () => oncePerState(store.databaseHandle, "lists", () => storeFacts(store.databaseHandle));
  return {
    "sessions.list (all projects)": {
      read: () => store.listSessionsPage({ trackedOnly: true, page: 1, pageSize: PAGE }),
      facts,
      answered: ({ pageInfo }) => ({ sessions: pageInfo.total }),
    },
    "sessions.cursor (all projects, voided only)": {
      read: () => store.listSessionsByCursor({ trackedOnly: true, voided: "only" }, { limit: PAGE }),
      facts,
      answered: () => ({}),
    },
    "sessions.cursor (all projects, rare Agent)": {
      read: () => store.listSessionsByCursor({ trackedOnly: true, agentClient: "absent-agent" }, { limit: PAGE }),
      facts,
      answered: () => ({}),
    },
    "agentReads.list": {
      read: () => store.listAgentReads({ page: 1, pageSize: PAGE }),
      facts,
      answered: ({ pageInfo }) => ({ audits: pageInfo.total }),
    },
    "dashboard.summary": {
      read: () => store.getDashboardSummary(),
      facts,
      answered: ({ finalizedSessions }) => ({ sessions: finalizedSessions }),
    },
    "knowledgePages.list": {
      read: () => store.listKnowledgePages({}),
      facts,
      answered: ({ items }) => ({ pages: items.length }),
    },
  };
}

/**
 * The scale case of each list.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @returns {Record<string, AnswerRead>}
 */
export function listCases(store, refs) {
  const { id } = refs.projects[0];
  return {
    ...storeListReads(store),
    "sessions.list": sessionList(store, id),
    "sessions.list (page 40)": sessionList(store, id, 40),
    "knowledge.list": knowledgeList(store, id),
    "knowledge.search.compact": knowledgeSearch(store, id, "billing"),
    "outstanding.list": pendingList(store, id),
    "session.detail": sessionDetail(store, refs.wideSessionId),
    "knowledgePage.versionCount": versionCount(store, refs.page0),
  };
}

/**
 * The lists of one project, or of one record, asked of the other ones.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {AnswerControls} controls
 * @returns {Record<string, AnswerShape[]>}
 */
export function listShapes(store, refs, controls) {
  const [first, second, third, fourth] = refs.projects;
  const { few, empty, judged, paged } = controls;
  const others = {
    "another project": second,
    "a third project": third,
    "a fourth project": fourth,
    "few Sessions": few,
    "judged records": judged,
    "no Session": empty,
  };
  /** @param {(projectId: string) => AnswerRead} read */
  const ofEach = (read) => Object.entries(others).map(([shape, { id }]) => ({ shape, ...read(id) }));
  return {
    "sessions.list": ofEach((id) => sessionList(store, id)),
    "sessions.list (page 40)": ofEach((id) => sessionList(store, id, 40)),
    "knowledge.list": ofEach((id) => knowledgeList(store, id)),
    "knowledge.search.compact": [
      { shape: "a word of every title", ...knowledgeSearch(store, first.id, "rule") },
      { shape: "a word of every body", ...knowledgeSearch(store, first.id, "about") },
      { shape: "a folder of some", ...knowledgeSearch(store, first.id, "area-") },
      { shape: "a folder of every one", ...knowledgeSearch(store, first.id, "src/") },
      { shape: "another project", ...knowledgeSearch(store, second.id, "rule") },
      { shape: "no match", ...knowledgeSearch(store, first.id, "absent") },
    ],
    "outstanding.list": ofEach((id) => pendingList(store, id)),
    "session.detail": [
      { shape: "another Session", ...sessionDetail(store, refs.sessionIds[0]) },
      { shape: "three events", ...sessionDetail(store, paged.sessionId) },
      { shape: "no event", ...sessionDetail(store, controls.sharingSessionId) },
    ],
    "knowledgePage.versionCount": [
      { shape: "saved twice", ...versionCount(store, paged.pageId) },
      { shape: "saved once", ...versionCount(store, paged.newPageId) },
    ],
  };
}
