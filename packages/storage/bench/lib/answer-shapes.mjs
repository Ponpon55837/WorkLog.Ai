import {
  fileHistoryFacts,
  graphPathFacts,
  graphTotalsFacts,
  hotspotFacts,
  rawCopyFacts,
  relatedWorkFacts,
  shownRawFacts,
  textMatchFacts,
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
import { contextShapes, indexReads, recall } from "./answers/context.mjs";
import { finalizeFacts, finalizeShapes } from "./answers/finalize.mjs";
import { listCases, listShapes, storeListReads } from "./answers/lists.mjs";
import { rangeCases, rangeShapes, rangeStoreReads } from "./answers/ranges.mjs";
import { reviewCases, reviewShapes, reviewStoreReads } from "./answers/review.mjs";
import { pathAt } from "./synthetic-scale.mjs";

/**
 * @typedef {import("../../src/index.js").WorkIntelligenceStore} Store
 * @typedef {import("./answer-costs.mjs").AnswerCosts} AnswerCosts
 * @typedef {import("./answer-costs.mjs").AnswerMeasurement} AnswerMeasurement
 * @typedef {import("./answer-facts.mjs").AnswerFacts} AnswerFacts
 * @typedef {import("./answer-costs.mjs").AnswerCost} AnswerCost
 * @typedef {import("./answer-costs.mjs").StatementWork} StatementWork
 * @typedef {import("./synthetic-scale.mjs").ScaleRefs & { sessionIds: string[], newestSessionIds: string[], wideSessionId: string, page0: string, knowledge0: string }} ScaleRefs
 * @typedef {{ read: () => any, facts: (result: any) => AnswerFacts, answered: (result: any) => AnswerFacts }} AnswerRead `facts`: counted from the tables; a read whose answer names what was asked (the days of a report, the page shown) is given to it. `answered`: the facts the read itself reports
 * @typedef {AnswerRead & { shape: string }} AnswerShape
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
/** How the scale cases of a statement of the whole finalizeSession call begin (lib/finalize-call.mjs, splitCall). */
const CALL_CASE = "finalizeSession (call): ";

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
  facts: () => graphPathFacts(store.databaseHandle, file),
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
 * The hotspots of a range of days: how many files they list, and how many there are.
 * @param {Store} store
 * @param {string} from
 * @param {string} to
 * @param {number} [limit] the files it lists
 */
const hotspots = (store, from, to, limit = 20) => ({
  read: () => store.getHotspots({ from, to, limit }),
  facts: () => hotspotFacts(store.databaseHandle, { from, to, limit }),
  answered: ({ items, total }) => ({
    files: total,
    listedFiles: items.length,
    previews: items.reduce((sum, { recentSessions }) => sum + recentSessions.length, 0),
    shortFiles: items.filter(({ sessionCount }) => sessionCount < 5).length,
  }),
});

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
 * @returns {Record<string, AnswerRead>}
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
 * @param {string} candidateRequestId the open request of the largest project
 * @returns {Record<string, AnswerRead>}
 */
export function answerCases(store, refs, candidateRequestId) {
  const big = refs.projects[0];
  const newestPath = store.getSessionById(refs.newestSessionIds[0])?.changedFiles.at(-1);
  if (newestPath === undefined) throw new Error("The newest synthetic Session lists no file for the path search.");
  return {
    "graph (first page)": graphPage(store, { projectId: big.id }),
    "graph (path search)": graphPath(store, { projectId: big.id, path: newestPath }),
    "fileHistory (hot file)": fileHistory(store, big, refs.hotPath),
    "hotspots (date range)": hotspots(store, "2026-03-01", "2026-03-31"),
    "sessions.list (query)": textSearch(store, "graph"),
    relatedWork: relatedWork(store, refs.sessionIds[0]),
    ...listCases(store, refs),
    ...rangeCases(store),
    ...reviewCases(store, refs, candidateRequestId),
    ...indexReads(store, refs),
  };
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
  return {
    ...listShapes(store, refs, controls),
    ...rangeShapes(store, refs, controls),
    ...reviewShapes(store, refs, controls),
    ...contextShapes(store, refs, controls),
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
      { shape: "words of contradicted Knowledge", ...recall(store, "report pipeline") },
      { shape: "words with reports of voided Sessions", ...recall(store, "search ranking") },
      { shape: "words with reports of both kinds", ...recall(store, "export format") },
      { shape: "words few reports are about", ...recall(store, "queue worker") },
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
 * The states of the store that give the reads over all of it another shape: the texts of two control projects leave the
 * index, then fewer and fewer projects are tracked. Each state starts from the one before, so nothing is written twice.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {AnswerControls} controls
 * @returns {Array<{ shape: string, change: () => void, reads: Record<string, AnswerRead> }>}
 */
function storeStates(store, refs, controls) {
  const { projects } = refs;
  const texts = indexReads(store, refs);
  const tracked = { ...storeListReads(store), ...rangeStoreReads(store), ...reviewStoreReads(store) };
  const withdraw = (/** @type {{ id: string }} */ { id: projectId }) => {
    const live = store.databaseHandle
      .prepare("SELECT id FROM sessions WHERE project_id = ? AND voided_at IS NULL")
      .all(projectId);
    for (const { id } of live)
      store.setSessionVoid({ sessionId: String(id), voided: true, reason: "A withdrawn control." });
  };
  const ignore = (/** @type {Array<{ id: string }>} */ ...list) => {
    for (const { id } of list) store.updateProject(id, { status: "ignored" });
  };
  const pageList = { "knowledgePages.list": tracked["knowledgePages.list"] };
  const request = (/** @type {string} */ slug, /** @type {number} */ times) => {
    for (let time = 0; time < times; time += 1)
      store.requestKnowledgePageUpdate({ projectRoot: controls.largest.root, slug });
  };
  return [
    { shape: "a few texts withdrawn", change: () => withdraw(controls.few), reads: texts },
    { shape: "the largest texts withdrawn", change: () => withdraw(controls.largest), reads: texts },
    { shape: "every project tracked", change: () => {}, reads: tracked },
    { shape: "one project ignored", change: () => ignore(projects[9]), reads: tracked },
    { shape: "three ignored", change: () => ignore(projects[7], projects[8]), reads: tracked },
    { shape: "four ignored", change: () => ignore(projects[6]), reads: tracked },
    { shape: "half of them ignored", change: () => ignore(...projects.slice(projects.length / 2)), reads: tracked },
    { shape: "the first four", change: () => ignore(projects[4], controls.few), reads: tracked },
    { shape: "the first three", change: () => ignore(...projects.slice(3)), reads: tracked },
    { shape: "the first two", change: () => ignore(projects[2]), reads: tracked },
    { shape: "not the largest", change: () => ignore(projects[0]), reads: tracked },
    { shape: "the control projects", change: () => ignore(...projects), reads: tracked },
    {
      shape: "three control projects",
      change: () => ignore(controls.judged, controls.busy, controls.crowded),
      reads: tracked,
    },
    // The project left out holds contradicted Knowledge and none in doubt, which every other project has both of.
    { shape: "two control projects", change: () => ignore(controls.paged), reads: tracked },
    { shape: "a page with one request", change: () => request("architecture", 1), reads: pageList },
    { shape: "a page with more requests than are shown", change: () => request("architecture", 11), reads: pageList },
    { shape: "another page with three", change: () => request("pitfalls", 3), reads: pageList },
  ];
}

/**
 * One shape measured: the probed work of the listed statements beside the facts, counted at the same moment.
 * @param {AnswerCost} cost
 * @param {AnswerShape} shape
 * @param {{ value: any, totals: { bySql: Map<string, StatementWork> } }} probed a run of the shape's read
 * @returns {AnswerMeasurement}
 */
export function measureAnswer(cost, { shape, facts, answered }, { value, totals }) {
  return { shape, facts: facts(value), answered: answered(value), statements: statementWork(cost, totals.bySql) };
}

/**
 * Measures every shape but the scale case itself, for the listed cases of `names`: first those the control projects
 * give, then the finalize of other projects, then the reads of the whole store in each of its states.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {AnswerControls} controls
 * @param {{ costs: AnswerCosts, names: string[], probe: Probe, settle: (store: Store) => void }} options
 * @returns {Record<string, AnswerMeasurement[]>}
 */
export function measureControlShapes(store, refs, controls, { costs, names, probe, settle }) {
  /** @type {Record<string, AnswerMeasurement[]>} */
  const measured = Object.fromEntries(names.map((name) => [name, []]));
  const listed = (/** @type {string} */ name) => costs[name] !== undefined && names.includes(name);
  const measure = (/** @type {string} */ name, /** @type {AnswerShape} */ shape) => {
    shape.read();
    measured[name].push(measureAnswer(costs[name], shape, probe(shape.read)));
  };
  for (const [name, shapes] of Object.entries(controlShapes(store, refs, controls)))
    if (listed(name)) for (const shape of shapes) measure(name, shape);
  measureFinalizeShapes(store, refs, controls, { costs, names: names.filter(listed), probe, settle, measured });
  for (const { shape, change, reads } of storeStates(store, refs, controls)) {
    change();
    settle(store);
    for (const [name, read] of Object.entries(reads)) if (listed(name)) measure(name, { shape, ...read });
  }
  return measured;
}

/**
 * The listed statements of a whole finalizeSession call in other projects. A call runs once: a second one of the same
 * input finds the Session written.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {AnswerControls} controls
 * @param {{ costs: AnswerCosts, names: string[], probe: Probe, settle: (store: Store) => void, measured: Record<string, AnswerMeasurement[]> }} options
 */
function measureFinalizeShapes(store, refs, controls, { costs, names, probe, settle, measured }) {
  const calls = names.filter((name) => name.startsWith(CALL_CASE));
  if (calls.length === 0) return;
  for (const { shape, projectId, prepare } of finalizeShapes(store, refs, controls)) {
    const call = prepare();
    settle(store);
    const probed = probe(call);
    const facts = finalizeFacts(store.databaseHandle, { projectId, sessionId: probed.value.session.id });
    for (const name of calls)
      measured[name].push(measureAnswer(costs[name], { shape, ...answerOfCall(facts) }, probed));
  }
}

/**
 * A statement of the call as an answer: its facts are the same for every one, and the call reports none.
 * @param {AnswerFacts} facts
 * @returns {AnswerRead}
 */
export const answerOfCall = (facts) => ({
  read: () => {
    throw new Error("A finalize is measured where it is written.");
  },
  facts: () => facts,
  answered: () => ({}),
});
