import {
  fileSessionsFacts,
  graphTotalsFacts,
  hotspotFacts,
  recallFacts,
  relatedWorkFacts,
  textMatchFacts,
} from "./answer-facts.mjs";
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
 * @typedef {{ fewId: string, emptyId: string, sharingSessionId: string, aloneSessionId: string }} AnswerControls
 */

/*
 * The reads whose cost follows the size of their answer, each asked in several shapes: the scale case itself (the first
 * one), other sizes, one whose answer is at most 1% of what it is chosen from, and one with an
 * empty answer. Every shape is held to the same recorded coefficients (scale-answer-costs.json), so a coefficient that
 * only fits the scale case, or a read that walks the whole project, fails at a shape.
 */

export const PAGE = 20;
export const GRAPH_PAGE_SIZE = 180;

/** A word, and a folder, that only the Sessions of `addAnswerControls` hold. */
const RARE_WORD = "quokka";
const ABSENT_WORD = "zyzzyva";
/** The files a hotspots read lists. */
const HOTSPOT_LIMIT = 20;

/**
 * Adds what the generated data lacks: a project with a few Sessions (no link, no live Evidence, no active Knowledge,
 * one file that two of them share) and one with no Session. The few hold one withdrawn record of each kind as well (a
 * voided Session with its Evidence, an archived Knowledge), so a total that forgets to leave them out is off by one.
 * Written after the scale cases and the finalize samples were measured, so it moves none of them. The projections must
 * be settled after it.
 * @param {Store} store
 * @param {(name: string) => string} rootOf an existing directory for a project of this name
 * @returns {AnswerControls}
 */
export function addAnswerControls(store, rootOf) {
  const [few, empty] = ["few", "empty"].map((name) => {
    const project = store.addProject(`Answer control ${name}`, rootOf(name));
    store.updateProject(project.id, { status: "tracked" });
    return project;
  });
  const sharing = finalizeControl(store, few.rootPath, 0, ["control/shared.ts", "control/own-0.ts"]);
  finalizeControl(store, few.rootPath, 1, ["control/shared.ts", "control/own-1.ts"]);
  const alone = finalizeControl(store, few.rootPath, 2, ["control/alone.ts"]);
  const withdrawn = finalizeControl(store, few.rootPath, 3, ["control/shared.ts"]);
  store.attachEvidence({ sessionId: withdrawn, kind: "test", reference: "answer-control" });
  store.setSessionVoid({ sessionId: withdrawn, voided: true, reason: "A withdrawn control." });
  archiveControlKnowledge(store, few.rootPath);
  return { fewId: few.id, emptyId: empty.id, sharingSessionId: sharing, aloneSessionId: alone };
}

/**
 * Finalizes one Session of the control project and returns its id.
 * @param {Store} store
 * @param {string} projectRoot
 * @param {number} index
 * @param {string[]} changedFiles
 * @returns {string}
 */
function finalizeControl(store, projectRoot, index, changedFiles) {
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: `answer-control-${index}`,
    title: `Answer control ${index} ${RARE_WORD}`,
    summary: "A Session of the control project.",
    changedFiles,
    verification: { status: "passed", summary: "synthetic" },
  });
  if (result.outcome !== "finalized") throw new Error(`Could not add answer control Session ${index}.`);
  return result.session.id;
}

/**
 * Records one Knowledge of the control project and archives it. It does not hold the rare word: recall's index keeps an
 * archived Knowledge, so its matches would no longer be the texts it ranks (lib/answer-facts.mjs, recallFacts).
 * @param {Store} store
 * @param {string} projectRoot
 */
function archiveControlKnowledge(store, projectRoot) {
  const recorded = store.recordKnowledge({
    projectRoot,
    idempotencyKey: "answer-control",
    kind: "pattern",
    title: "Answer control",
    body: "An archived Knowledge of the control project.",
  });
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Could not add the answer control Knowledge.");
  store.updateKnowledge({ projectRoot, knowledgeId: recorded.knowledge.id, status: "archived" });
}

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
  facts: () => fileSessionsFacts(store.databaseHandle, { projectId: project.id, path }),
  answered: ({ files }) => ({ sessions: files[0]?.totals.sessions ?? 0 }),
});

/**
 * The hotspots of a range of days, which say how many files they list and not how many they counted.
 * @param {Store} store
 * @param {{ from: string, to: string }} days
 */
const hotspots = (store, days) => ({
  read: () => store.getHotspots({ ...days, limit: HOTSPOT_LIMIT }),
  facts: () => hotspotFacts(store.databaseHandle, { ...days, limit: HOTSPOT_LIMIT }),
  answered: ({ items }) => ({
    listedFiles: items.length,
    previews: items.reduce((sum, item) => sum + item.recentSessions.length, 0),
  }),
});

/**
 * The first page of the Sessions that hold a word, over every project.
 * @param {Store} store
 * @param {string} word
 */
const textSearch = (store, word) => ({
  read: () => store.listSessionsPage({ query: word, page: 1, pageSize: PAGE }),
  facts: () => textMatchFacts(store.databaseHandle, { word }),
  answered: ({ pageInfo }) => ({ matches: pageInfo.total }),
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
 * The scale case of each listed read, by the name it has in scale.bench.mjs.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @returns {Record<string, Omit<AnswerShape, "shape">>}
 */
export function answerCases(store, refs) {
  const big = refs.projects[0];
  const newestPath = store.getSessionById(refs.newestSessionIds[0])?.changedFiles.at(-1);
  if (newestPath === undefined) throw new Error("The newest synthetic Session lists no file for the path search.");
  return {
    "graph (first page)": graphPage(store, { projectId: big.id }),
    "graph (path search)": graphPath(store, { projectId: big.id, path: newestPath }),
    "fileHistory (hot file)": fileHistory(store, big, refs.hotPath),
    "hotspots (date range)": hotspots(store, { from: "2026-03-01", to: "2026-03-31" }),
    "sessions.list (query)": textSearch(store, "graph"),
    relatedWork: relatedWork(store, refs.sessionIds[0]),
    recall: recall(store, "graph renderer"),
  };
}

/**
 * The other shapes of each listed read. The recorded coefficients come from S alone, some constants from the empty
 * answer there and the steps of a feedback row from "Knowledge only"; every shape at M and L checks them.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {AnswerControls} controls
 * @returns {Record<string, AnswerShape[]>}
 */
function controlShapes(store, refs, controls) {
  const [big, second] = refs.projects;
  // Few enough Sessions at L for the path search (it stops at 1,000 edges), enough at S for 2 steps each to show.
  const warmPath = pathAt(6);
  const absentPath = "src/absent/none.ts";
  return {
    "graph (first page)": [
      { shape: "another project", ...graphPage(store, { projectId: second.id }) },
      { shape: "few Sessions", ...graphPage(store, { projectId: controls.fewId }) },
      { shape: "no Session", ...graphPage(store, { projectId: controls.emptyId }) },
    ],
    "graph (path search)": [
      { shape: "another file", ...graphPath(store, { projectId: big.id, path: warmPath }) },
      { shape: "a file of one Session", ...graphPath(store, { projectId: big.id, path: refs.coldPath }) },
      { shape: "no such file", ...graphPath(store, { projectId: big.id, path: absentPath }) },
    ],
    "fileHistory (hot file)": [
      { shape: "another file", ...fileHistory(store, big, pathAt(1)) },
      { shape: "a file of one Session", ...fileHistory(store, big, refs.coldPath) },
      { shape: "no such file", ...fileHistory(store, big, absentPath) },
    ],
    "hotspots (date range)": [
      { shape: "two months", ...hotspots(store, { from: "2025-09-01", to: "2025-10-31" }) },
      { shape: "three days", ...hotspots(store, { from: "2026-03-01", to: "2026-03-03" }) },
      { shape: "no Session", ...hotspots(store, { from: "2030-01-01", to: "2030-01-31" }) },
    ],
    "sessions.list (query)": [
      { shape: "nearly every Session", ...textSearch(store, "synthetic") },
      { shape: "a rare word", ...textSearch(store, RARE_WORD) },
      { shape: "no match", ...textSearch(store, ABSENT_WORD) },
    ],
    relatedWork: [
      { shape: "another start", ...relatedWork(store, refs.newestSessionIds[0]) },
      { shape: "one related Session", ...relatedWork(store, controls.sharingSessionId) },
      { shape: "nothing related", ...relatedWork(store, controls.aloneSessionId) },
    ],
    recall: [
      { shape: "other words", ...recall(store, "billing sync") },
      { shape: "Knowledge only", ...recall(store, "rule") },
      { shape: "a rare word", ...recall(store, RARE_WORD) },
      { shape: "no match", ...recall(store, ABSENT_WORD) },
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
