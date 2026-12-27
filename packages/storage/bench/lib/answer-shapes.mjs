import {
  activeKnowledgeFacts,
  fileHistoryFacts,
  fileSessionsFacts,
  graphTotalsFacts,
  hotspotFacts,
  liveSessionFacts,
  pageVersionFacts,
  pendingItemFacts,
  rawCopyFacts,
  recallFacts,
  relatedWorkFacts,
  sessionEventFacts,
  shownRawFacts,
  textMatchFacts,
  timelineTotalsFacts,
  trackedProjectFacts,
} from "./answer-facts.mjs";
import {
  BROAD_PATH,
  BUSY_WORD,
  COPIED_WORDS,
  CROWDED_PATH,
  CROWDED_WORD,
  JUDGED_PATH,
  JUDGED_WORD,
  LARGEST_WORD,
  MOST_HITS,
  OTHER_CROWDED_PATH,
  OTHER_SPELLING,
  RARE_WORD,
  SHARED_PATH,
  UNJUDGED_WORD,
  WITHDRAWN_WORD,
} from "./answer-controls.mjs";
import { statementWork } from "./answer-costs.mjs";
import { pathAt } from "./synthetic-scale.mjs";

/**
 * @typedef {import("../../src/index.js").WorkIntelligenceStore} Store
 * @typedef {import("./answer-costs.mjs").AnswerCosts} AnswerCosts
 * @typedef {import("./answer-costs.mjs").AnswerMeasurement} AnswerMeasurement
 * @typedef {import("./answer-facts.mjs").AnswerFacts} AnswerFacts
 * @typedef {import("./answer-costs.mjs").AnswerCost} AnswerCost
 * @typedef {import("./answer-costs.mjs").StatementWork} StatementWork
 * @typedef {import("./synthetic-scale.mjs").ScaleRefs & { sessionIds: string[], newestSessionIds: string[] }} ScaleRefs
 * @typedef {{ shape: string, read: () => any, facts: () => AnswerFacts, answered: (result: any) => AnswerFacts }} AnswerShape `answered`: the facts the read itself reports
 * @typedef {(run: () => any) => { value: any, totals: { bySql: Map<string, StatementWork> } }} Probe
 * @typedef {import("./answer-controls.mjs").AnswerControls} AnswerControls
 */

/*
 * The reads whose cost follows the size of their answer, each asked in several shapes: the scale case itself (the first
 * one), other sizes, one whose answer is at most 1% of what it is chosen from, and one with an empty
 * answer. Every shape is held to the same recorded coefficients (scale-answer-costs.json), so a coefficient that
 * only fits the scale case, or a read that walks the whole project, fails at a shape.
 */

export const PAGE = 20;
export const GRAPH_PAGE_SIZE = 180;

const ABSENT_WORD = "zyzzyva";
/** The active titles a candidate context reads (packages/storage/src/knowledge-candidates.ts, EXISTING_KNOWLEDGE_LIMITS). */
const LISTED_TITLES = 300;
/** How many rows a shape of many adds (`withMany`). */
const MANY = 100;
const MANY_PROJECTS_SQL = `INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
  SELECT 'many-' || key, 'Many ' || key, '/many/' || key, 'tracked', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
    FROM json_each(?)`;
const MANY_EVENTS_SQL = `INSERT INTO work_events (id, session_id, type, summary, occurred_at)
  SELECT 'many-' || key, ?2, 'note', 'One of many.', '2026-01-01T00:00:00.000Z' FROM json_each(?1)`;
const MANY_VERSIONS_SQL = `INSERT INTO knowledge_page_versions
    (id, page_id, project_id, version, title, question, sections_json, author, created_at)
  SELECT 'many-' || key, page.id, project_id, version + 1 + key, title, question, sections_json, 'agent', updated_at
    FROM json_each(?) CROSS JOIN knowledge_pages page WHERE page.id = ?`;

/**
 * The first page of a project's graph. Its totals are the nodes by kind.
 * @param {Store} store
 * @param {{ projectId: string }} scope
 */
const graphPage = (store, scope) => ({
  read: () => store.getGraph({ ...scope, pageSize: GRAPH_PAGE_SIZE }),
  facts: () => graphTotalsFacts(store.databaseHandle, scope),
  answered: ({ totalNodesByKind }) => ({
    sessions: totalNodesByKind.session ?? 0,
    files: totalNodesByKind.file ?? 0,
    knowledge: totalNodesByKind.knowledge ?? 0,
    evidence: totalNodesByKind.evidence ?? 0,
  }),
});

/**
 * The path from a project to one of its files. It does not say how many Sessions changed the file.
 * @param {Store} store
 * @param {{ projectId: string, path: string }} file
 */
const graphPath = (store, file) => ({
  read: () =>
    store.getGraphPath({
      projectId: file.projectId,
      from: `project:${file.projectId}`,
      to: `file:${file.projectId}:${file.path}`,
    }),
  facts: () => fileSessionsFacts(store.databaseHandle, file),
  answered: () => ({}),
});

/**
 * One file's history.
 * @param {Store} store
 * @param {{ id: string, root: string }} project
 * @param {string} path
 */
const fileHistory = (store, project, path) => ({
  read: () => store.getFileHistory({ projectRoot: project.root, paths: [path] }),
  facts: () => fileHistoryFacts(store.databaseHandle, { projectId: project.id, path }),
  answered: ({ files: [{ totals }], knowledge, knowledgeOmitted = 0 }) => ({
    applicableRules: knowledge.length + knowledgeOmitted,
    sessions: totals.sessions,
    pendingItems: totals.pendingItems,
    broadSessions: totals.broadChanges,
    statuses: Object.keys(totals.verification).length,
  }),
});

/**
 * The hotspots of a range of days, which say how many files they list and not how many they counted.
 * @param {Store} store
 * @param {string} from
 * @param {string} to
 * @param {number} [limit] the files it lists
 */
const hotspots = (store, from, to, limit = 20) => ({
  read: () => store.getHotspots({ from, to, limit }),
  facts: () => hotspotFacts(store.databaseHandle, { from, to, limit }),
  answered: ({ items }) => ({
    listedFiles: items.length,
    previews: items.reduce((sum, { recentSessions }) => sum + recentSessions.length, 0),
    shortFiles: items.filter(({ sessionCount }) => sessionCount < 5).length,
  }),
});

/**
 * A shape whose read and facts see `change`. It is rolled back, so no other read sees it.
 * @param {Store} store
 * @param {(database: Store["databaseHandle"]) => void} change
 * @param {Omit<AnswerShape, "shape">} shape
 * @returns {Omit<AnswerShape, "shape">}
 */
function afterChange(store, change, { read, facts, answered }) {
  /** @template T @param {() => T} run @returns {T} */
  const changed = (run) => {
    const database = store.databaseHandle;
    database.exec("BEGIN");
    try {
      change(database);
      return run();
    } finally {
      database.exec("ROLLBACK");
    }
  };
  return { read: () => changed(read), facts: () => changed(facts), answered };
}

/**
 * A shape whose read and facts see only these projects tracked.
 * @param {Store} store
 * @param {string[]} projectIds
 * @param {Omit<AnswerShape, "shape">} shape
 */
const amongProjects = (store, projectIds, shape) =>
  afterChange(
    store,
    (database) =>
      database
        .prepare("UPDATE projects SET status = 'paused' WHERE id NOT IN (SELECT value FROM json_each(?))")
        .run(JSON.stringify(projectIds)),
    shape,
  );

/**
 * A shape whose read and facts see `MANY` more rows, which `insert` makes from the keys of its first parameter. One
 * more step for each is then more than the slack of a formula, also where the generated data holds few of them.
 * @param {Store} store
 * @param {string} insert
 * @param {string[]} parameters
 * @param {Omit<AnswerShape, "shape">} shape
 */
const withMany = (store, insert, parameters, shape) =>
  afterChange(
    store,
    (database) => database.prepare(insert).run(JSON.stringify(Array.from({ length: MANY }, () => 0)), ...parameters),
    shape,
  );

/**
 * One numbered page of the Sessions of a project, or of every tracked one.
 * @param {Store} store
 * @param {{ projectId?: string, page?: number }} list
 */
const sessionList = (store, { projectId, page = 1 }) => ({
  read: () => store.listSessionsPage({ projectId, trackedOnly: true, page, pageSize: PAGE }),
  facts: () => liveSessionFacts(store.databaseHandle, { projectId }),
  answered: ({ pageInfo }) => ({ sessions: pageInfo.total }),
});

/**
 * The Sessions of an Agent that has none, over every tracked project.
 * @param {Store} store
 */
const absentAgentSessions = (store) => ({
  read: () => store.listSessionsByCursor({ trackedOnly: true, agentClient: "absent-agent" }, { limit: PAGE }),
  facts: () => trackedProjectFacts(store.databaseHandle),
  answered: () => ({}),
});

/**
 * One Session with everything it recorded.
 * @param {Store} store
 * @param {string} sessionId
 */
const sessionDetail = (store, sessionId) => ({
  read: () => store.getSessionDetail(sessionId),
  facts: () => sessionEventFacts(store.databaseHandle, sessionId),
  answered: ({ events }) => ({ events: events.length }),
});

/**
 * The first page of a project's active Knowledge.
 * @param {Store} store
 * @param {string} projectId
 */
const knowledgeList = (store, projectId) => ({
  read: () => store.searchKnowledge({ projectId, page: 1, pageSize: PAGE }),
  facts: () => activeKnowledgeFacts(store.databaseHandle, { projectId }),
  answered: ({ pageInfo }) => ({ knowledge: pageInfo.total }),
});

/**
 * The first page of a project's pending items.
 * @param {Store} store
 * @param {string} projectId
 */
const pendingItems = (store, projectId) => ({
  read: () => store.listOutstandingItems({ projectId, status: "pending", page: 1, pageSize: PAGE }),
  facts: () => pendingItemFacts(store.databaseHandle, { projectId }),
  answered: ({ pageInfo }) => ({ items: pageInfo.total }),
});

/**
 * How many versions a Knowledge page has.
 * @param {Store} store
 * @param {string} pageId
 */
const pageVersions = (store, pageId) => ({
  read: () => store.countKnowledgePageVersions(pageId),
  facts: () => pageVersionFacts(store.databaseHandle, pageId),
  answered: ({ versionCount }) => ({ versions: versionCount }),
});

/**
 * The first page of the timeline of a range of days, with the totals of the range.
 * @param {Store} store
 * @param {{ from: string, to: string, projectId?: string }} range
 */
const timeline = (store, range) => ({
  read: () => store.getTimeline(range),
  facts: () => timelineTotalsFacts(store.databaseHandle, range),
  answered: ({ totals }) => ({
    sessions: totals.days.reduce((sum, day) => sum + day.sessions, 0),
    activeDays: totals.days.length,
    createdKnowledge: totals.knowledgeEvents.created,
  }),
});

/**
 * The context of the open candidate request of a project. It says how many titles it left out for any reason, not how
 * many the project has.
 * @param {Store} store
 * @param {string} projectId
 * @param {string} requestId
 */
const candidateContext = (store, projectId, requestId) => ({
  read: () => store.getKnowledgeCandidateContext({ requestId }),
  facts: () => activeKnowledgeFacts(store.databaseHandle, { projectId, window: LISTED_TITLES }),
  answered: () => ({}),
});

/**
 * Opens a candidate request of a project and returns the shape of its context.
 * @param {Store} store
 * @param {{ id: string, root: string }} project
 */
function requestedCandidates(store, project) {
  const opened = store.requestKnowledgeCandidates(project.root);
  if (opened.outcome !== "knowledge_candidate_request") throw new Error("Could not open a candidate request.");
  return candidateContext(store, project.id, opened.request.id);
}

/**
 * The first page of the Sessions that hold a word, over every project.
 * @param {Store} store
 * @param {string} word
 */
const textSearch = (store, word) => ({
  read: () => store.listSessionsPage({ query: word, page: 1, pageSize: PAGE }),
  facts: () => textMatchFacts(store.databaseHandle, { word, limit: PAGE }),
  answered: ({ items, pageInfo }) => ({ matches: pageInfo.total, pageMatches: items.length }),
});

/**
 * The related work of one Session.
 * @param {Store} store
 * @param {string} sessionId
 */
const relatedWork = (store, sessionId) => ({
  read: () => store.getRelatedWork(sessionId),
  facts: () => relatedWorkFacts(store.databaseHandle, { sessionId }),
  answered: ({ coverage }) => ({ sessions: coverage.examined }),
});

/**
 * A recall over every project. What it lists and what it says it left out are the documents it ranked.
 * @param {Store} store
 * @param {string} q
 */
const recall = (store, q) => ({
  read: () => store.recall({ q, limit: 8 }),
  facts: () => recallFacts(store.databaseHandle, { words: q.split(" ") }),
  answered: ({ hits, omitted = [] }) => ({
    knowledge:
      hits.filter((hit) => hit.type === "knowledge").length +
      (omitted.find(({ section }) => section === "knowledge")?.count ?? 0),
  }),
});

/**
 * A recall of words that only raw texts hold, of which many Sessions have a copy.
 * @param {Store} store
 * @param {string[]} words
 */
const copiedText = (store, ...words) => ({
  read: () => store.recall({ q: words.join(" "), limit: 8 }),
  facts: () => rawCopyFacts(store.databaseHandle, { words }),
  answered: () => ({}),
});

/**
 * A recall whose every hit is a section of a largest document.
 * @param {Store} store
 * @param {number} limit
 */
const largestDocuments = (store, limit) => ({
  read: () => store.recall({ q: LARGEST_WORD, limit }),
  facts: () => shownRawFacts(store.databaseHandle, { word: LARGEST_WORD, limit }),
  answered: ({ hits }) => ({ shownDocuments: hits.length }),
});

/**
 * The scale case of each read asked of the control projects, by the name it has in scale-cases.json. Their data is the
 * same at every tier, so the growth formulas say the read does not depend on the rest of the database.
 * @param {Store} store
 * @returns {Record<string, Omit<AnswerShape, "shape">>}
 */
export function controlCases(store) {
  return {
    "recall (same text)": copiedText(store, COPIED_WORDS.most),
    "recall (largest documents)": largestDocuments(store, MOST_HITS),
  };
}

/**
 * The scale case of each listed read, by the name it has in scale.bench.mjs.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {string} candidateRequestId the open candidate request of the largest project
 * @returns {Record<string, Omit<AnswerShape, "shape">>}
 */
export function answerCases(store, refs, candidateRequestId) {
  const big = refs.projects[0];
  const newestPath = store.getSessionById(refs.newestSessionIds[0])?.changedFiles.at(-1);
  if (newestPath === undefined) throw new Error("The newest synthetic Session lists no file for the path search.");
  const { wideSessionId, page0 } = refs;
  if (wideSessionId === undefined || page0 === undefined)
    throw new Error("The synthetic data names no Session of many events or no page of many versions.");
  return {
    "sessions.list": sessionList(store, { projectId: big.id }),
    "sessions.list (page 40)": sessionList(store, { projectId: big.id, page: 40 }),
    "sessions.list (all projects)": sessionList(store, {}),
    "sessions.cursor (all projects, rare Agent)": absentAgentSessions(store),
    "session.detail": sessionDetail(store, wideSessionId),
    "knowledge.list": knowledgeList(store, big.id),
    "outstanding.list": pendingItems(store, big.id),
    "knowledgePage.versionCount": pageVersions(store, page0),
    "timeline (month)": timeline(store, { from: "2026-03-01", to: "2026-03-31" }),
    "timeline (year)": timeline(store, { from: "2026-01-01", to: "2026-12-31" }),
    "candidates.context": candidateContext(store, big.id, candidateRequestId),
    "graph (first page)": graphPage(store, { projectId: big.id }),
    "graph (path search)": graphPath(store, { projectId: big.id, path: newestPath }),
    "fileHistory (hot file)": fileHistory(store, big, refs.hotPath),
    "hotspots (date range)": hotspots(store, "2026-03-01", "2026-03-31"),
    "sessions.list (query)": textSearch(store, "graph"),
    relatedWork: relatedWork(store, refs.sessionIds[0]),
    recall: recall(store, "graph renderer"),
  };
}

/**
 * The Session of a project that recorded the most events.
 * @param {Store} store
 * @param {string} projectId
 * @returns {string}
 */
function mostEvents(store, projectId) {
  const row = store.databaseHandle
    .prepare(
      `SELECT s.id FROM sessions s JOIN work_events e ON e.session_id = s.id WHERE s.project_id = ? AND s.voided_at IS NULL
        GROUP BY s.id ORDER BY COUNT(*) DESC, s.id LIMIT 1`,
    )
    .get(projectId);
  return String(row?.id);
}

/**
 * A Knowledge page of one version.
 * @param {Store} store
 * @returns {string}
 */
function writtenOnce(store) {
  const row = store.databaseHandle
    .prepare("SELECT page_id AS id FROM knowledge_page_versions GROUP BY page_id HAVING COUNT(*) = 1 ORDER BY page_id")
    .get();
  return String(row?.id);
}

/**
 * The other shapes of each listed read, more of them than the things a statement is charged for (answerCostProblems in
 * lib/answer-costs.mjs), so that no two sets of whole numbers fit them.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {AnswerControls} controls
 * @returns {Record<string, AnswerShape[]>}
 */
function controlShapes(store, refs, controls) {
  const [big, second, third] = refs.projects;
  // Few enough Sessions at L for the path search (it stops at 1,000 edges), enough at S for 2 steps each to show.
  const warmPath = pathAt(6);
  const absentPath = "src/absent/none.ts";
  const listsOf = (/** @type {(projectId: string) => Omit<AnswerShape, "shape">} */ list) => [
    { shape: "another project", ...list(second.id) },
    { shape: "a third project", ...list(third.id) },
    { shape: "judged records", ...list(controls.judged.id) },
    { shape: "an empty project", ...list(controls.empty.id) },
  ];
  const amongSome = (/** @type {Omit<AnswerShape, "shape">} */ list) => [
    { shape: "one tracked project", ...amongProjects(store, [big.id], list) },
    { shape: "two tracked projects", ...amongProjects(store, [second.id, third.id], list) },
    {
      shape: "small tracked projects",
      ...amongProjects(store, [controls.few.id, controls.empty.id, controls.judged.id], list),
    },
    { shape: "no tracked project", ...amongProjects(store, [], list) },
  ];
  // The day totals are charged for six things, so they need more ranges than the other lists have shapes.
  const timelines = [
    { shape: "two months", ...timeline(store, { from: "2025-09-01", to: "2025-10-31" }) },
    { shape: "a week", ...timeline(store, { from: "2026-01-05", to: "2026-01-11" }) },
    {
      shape: "a month of one project",
      ...timeline(store, { from: "2026-03-01", to: "2026-03-31", projectId: big.id }),
    },
    {
      shape: "half a year of one project",
      ...timeline(store, { from: "2025-07-01", to: "2025-12-31", projectId: big.id }),
    },
    { shape: "a crowded day", ...timeline(store, { from: controls.days.crowded, to: controls.days.crowded }) },
    { shape: "failed Sessions", ...timeline(store, { from: controls.days.failed, to: controls.days.failed }) },
    { shape: "no Session", ...timeline(store, { from: "2030-01-01", to: "2030-01-31" }) },
  ];
  return {
    "sessions.list": listsOf((projectId) => sessionList(store, { projectId })),
    "sessions.list (page 40)": listsOf((projectId) => sessionList(store, { projectId, page: 40 })),
    "sessions.list (all projects)": amongSome(sessionList(store, {})),
    "sessions.cursor (all projects, rare Agent)": [
      ...amongSome(absentAgentSessions(store)),
      { shape: "many more projects", ...withMany(store, MANY_PROJECTS_SQL, [], absentAgentSessions(store)) },
    ],
    "session.detail": [
      { shape: "a control Session", ...sessionDetail(store, controls.judgedSessionId) },
      { shape: "the most events of another project", ...sessionDetail(store, mostEvents(store, second.id)) },
      { shape: "another Session", ...sessionDetail(store, refs.newestSessionIds[0]) },
      {
        shape: "many more events",
        ...withMany(store, MANY_EVENTS_SQL, [controls.judgedSessionId], sessionDetail(store, controls.judgedSessionId)),
      },
    ],
    "knowledge.list": listsOf((projectId) => knowledgeList(store, projectId)),
    "outstanding.list": listsOf((projectId) => pendingItems(store, projectId)),
    "knowledgePage.versionCount": [
      { shape: "one version", ...pageVersions(store, writtenOnce(store)) },
      {
        shape: "many more versions",
        ...withMany(store, MANY_VERSIONS_SQL, [writtenOnce(store)], pageVersions(store, writtenOnce(store))),
      },
      { shape: "never written", ...pageVersions(store, controls.unwrittenPageId) },
    ],
    "timeline (month)": [
      { shape: "a year", ...timeline(store, { from: "2026-01-01", to: "2026-12-31" }) },
      ...timelines,
    ],
    "timeline (year)": [
      { shape: "a month", ...timeline(store, { from: "2026-03-01", to: "2026-03-31" }) },
      ...timelines,
    ],
    "candidates.context": controls.titled.map((project, index) => ({
      shape: `a full window (${index + 1})`,
      ...requestedCandidates(store, project),
    })),
    "graph (first page)": [
      { shape: "another project", ...graphPage(store, { projectId: second.id }) },
      { shape: "a third project", ...graphPage(store, { projectId: third.id }) },
      { shape: "few Sessions", ...graphPage(store, { projectId: controls.few.id }) },
      { shape: "judged records", ...graphPage(store, { projectId: controls.judged.id }) },
      { shape: "no Session", ...graphPage(store, { projectId: controls.empty.id }) },
    ],
    "graph (path search)": [
      { shape: "another file", ...graphPath(store, { projectId: big.id, path: warmPath }) },
      { shape: "a file of one Session", ...graphPath(store, { projectId: big.id, path: refs.coldPath }) },
      { shape: "no such file", ...graphPath(store, { projectId: big.id, path: absentPath }) },
      { shape: "a Session of many files", ...graphPath(store, { projectId: controls.judged.id, path: JUDGED_PATH }) },
      { shape: "another spelling", ...graphPath(store, { projectId: controls.judged.id, path: OTHER_SPELLING }) },
      { shape: "two common spellings", ...graphPath(store, { projectId: controls.crowded.id, path: CROWDED_PATH }) },
    ],
    "fileHistory (hot file)": [
      { shape: "another file", ...fileHistory(store, big, pathAt(1)) },
      { shape: "another project", ...fileHistory(store, second, refs.hotPath) },
      { shape: "failed Sessions", ...fileHistory(store, controls.judged, JUDGED_PATH) },
      { shape: "a Session of many files", ...fileHistory(store, controls.judged, BROAD_PATH) },
      { shape: "Sessions without decisions", ...fileHistory(store, controls.few, SHARED_PATH) },
      { shape: "two common spellings", ...fileHistory(store, controls.crowded, OTHER_CROWDED_PATH) },
      { shape: "a file of one Session", ...fileHistory(store, big, refs.coldPath) },
      { shape: "no such file", ...fileHistory(store, big, absentPath) },
    ],
    "hotspots (date range)": [
      { shape: "two months", ...hotspots(store, "2025-09-01", "2025-10-31") },
      { shape: "a week", ...hotspots(store, "2026-01-05", "2026-01-11") },
      { shape: "three days", ...hotspots(store, "2026-03-01", "2026-03-03") },
      { shape: "one day", ...hotspots(store, "2026-02-10", "2026-02-10") },
      { shape: "the first 5 files", ...hotspots(store, "2026-03-01", "2026-03-31", 5) },
      { shape: "the first 50 files", ...hotspots(store, "2026-02-01", "2026-02-14", 50) },
      { shape: "the control Sessions", ...hotspots(store, controls.days.passed, controls.days.passed) },
      { shape: "failed Sessions", ...hotspots(store, controls.days.failed, controls.days.failed) },
      { shape: "a Session of many files", ...hotspots(store, controls.days.broad, controls.days.broad) },
      { shape: "no Session", ...hotspots(store, "2030-01-01", "2030-01-31") },
    ],
    "sessions.list (query)": [
      { shape: "another word", ...textSearch(store, "billing") },
      { shape: "nearly every Session", ...textSearch(store, "synthetic") },
      { shape: "a crowded week", ...textSearch(store, CROWDED_WORD) },
      { shape: "a week of 20,000", ...textSearch(store, BUSY_WORD) },
      { shape: "a rare word", ...textSearch(store, RARE_WORD) },
      { shape: "no match", ...textSearch(store, ABSENT_WORD) },
    ],
    relatedWork: [
      { shape: "another start", ...relatedWork(store, refs.newestSessionIds[0]) },
      { shape: "one file of many Sessions", ...relatedWork(store, controls.judgedSessionId) },
      { shape: "one related Session", ...relatedWork(store, controls.sharingSessionId) },
      { shape: "nothing related", ...relatedWork(store, controls.aloneSessionId) },
    ],
    recall: [
      { shape: "other words", ...recall(store, "billing sync") },
      { shape: "three words", ...recall(store, "graph billing rule") },
      { shape: "Knowledge only", ...recall(store, "rule") },
      { shape: "a judged Knowledge", ...recall(store, JUDGED_WORD) },
      { shape: "withdrawn feedback", ...recall(store, WITHDRAWN_WORD) },
      { shape: "no feedback", ...recall(store, UNJUDGED_WORD) },
      { shape: "two judged Knowledge", ...recall(store, `${JUDGED_WORD} ${WITHDRAWN_WORD}`) },
      { shape: "a rare word", ...recall(store, RARE_WORD) },
      { shape: "no match", ...recall(store, ABSENT_WORD) },
    ],
    "recall (same text)": [
      { shape: "fewer copies", ...copiedText(store, COPIED_WORDS.some) },
      { shape: "one copy", ...copiedText(store, COPIED_WORDS.one) },
      { shape: "two texts", ...copiedText(store, COPIED_WORDS.most, COPIED_WORDS.some) },
    ],
    "recall (largest documents)": [
      { shape: "fewer hits", ...largestDocuments(store, 8) },
      { shape: "one hit", ...largestDocuments(store, 1) },
    ],
  };
}

/**
 * One shape measured: the probed work of the listed statements beside the facts, counted at the same moment.
 * @param {AnswerCost} cost
 * @param {AnswerShape} shape
 * @param {{ value: any, totals: { bySql: Map<string, StatementWork> } }} probed a run of the shape's read
 * @returns {AnswerMeasurement}
 */
export function measureAnswer(cost, { shape, facts, answered }, { value, totals }) {
  return { shape, facts: facts(), answered: answered(value), statements: statementWork(cost, totals.bySql) };
}

/**
 * Measures every shape but the scale case itself, for the listed cases of `names`.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {AnswerControls} controls
 * @param {{ costs: AnswerCosts, names: string[], probe: Probe }} options
 * @returns {Record<string, AnswerMeasurement[]>}
 */
export function measureControlShapes(store, refs, controls, { costs, names, probe }) {
  return Object.fromEntries(
    Object.entries(controlShapes(store, refs, controls))
      .filter(([name]) => costs[name] && names.includes(name))
      .map(([name, shapes]) => [
        name,
        shapes.map((shape) => {
          shape.read();
          return measureAnswer(costs[name], shape, probe(shape.read));
        }),
      ]),
  );
}
