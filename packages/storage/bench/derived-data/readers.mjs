import console from "node:console";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { loadBuild, openStore } from "./build.mjs";

/*
 * node readers.mjs <new root> <new directory> <old root> <old directory> <rounds>: the same questions asked of both
 * builds' files. Per question: whether the answers are equal, VM steps and rows of one run, and the milliseconds of the
 * first run on a connection just opened (cold: an empty page cache, the system's own is warm) and of `rounds` runs in
 * turn (hot).
 */

const PAGE_SIZE = 20;
const COLD_RUNS = 5;
const NEEDLE = "xylophonequartz";
/** The size of the handoff whose last section holds NEEDLE. */
const LARGE_RAW = 1024 * 1024;

/** @typedef {{ build: import("./build.mjs").Build, directory: string, store: any }} Side */
/** @typedef {(store: any) => unknown} Question */

/** What follows the clock: of the read, and of the one Session this process writes to each file (`addLargeRaw`). */
const CLOCKED = new Set(["serverTime", "writeRevision", "updatedAt", "lastIngestedAt"]);

const answerText = (/** @type {unknown} */ answer) =>
  JSON.stringify(answer, (key, value) => (CLOCKED.has(key) ? undefined : value));

function subjects(/** @type {any} */ db) {
  const project = db
    .prepare(
      `SELECT p.id, p.root_path AS root FROM projects p JOIN sessions s ON s.project_id = p.id
       GROUP BY p.id ORDER BY COUNT(*) DESC, p.id LIMIT 1`,
    )
    .get();
  const paths = db
    .prepare(
      `SELECT j.value AS path FROM sessions s, json_each(s.changed_files_json) j WHERE s.project_id = ? AND s.voided_at IS NULL
       GROUP BY 1 ORDER BY COUNT(*) DESC, 1`,
    )
    .all(project.id)
    .map((/** @type {any} */ { path }) => path);
  const session = db
    .prepare(
      "SELECT id FROM sessions WHERE project_id = ? AND voided_at IS NULL ORDER BY completed_at DESC, id LIMIT 1",
    )
    .get(project.id).id;
  return { project, paths, session };
}

/** A page of the list by cursor: the cursor is taken once, from the page before it. */
function pageByCursor(/** @type {string} */ query, /** @type {number} */ page) {
  const cursors = new WeakMap();
  return (/** @type {any} */ store) => {
    if (!cursors.has(store)) {
      const walked = store.listSessionsByCursor({ query }, { limit: Math.min(200, PAGE_SIZE * (page - 1)) });
      cursors.set(store, walked.completeness.nextCursor);
    }
    const cursor = cursors.get(store);
    return store.listSessionsByCursor({ query }, { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) });
  };
}

/** @returns {Record<string, Question>} */
function questions(/** @type {ReturnType<typeof subjects>} */ { project, paths, session }) {
  const projectRoot = project.root;
  const [hot, cold] = [paths[0], paths.at(-1)];
  const folder = hot.split("/").slice(0, -1).join("/");
  const name = hot.split("/").at(-1);
  const file = (/** @type {string} */ path) => `file:${project.id}:${path}`;
  const lists = Object.fromEntries(
    [
      ["1%", "onehundredth"],
      ["10%", "onetenth"],
      ["100%", "everyone"],
    ].flatMap(([share, query]) => [
      [`list ${share}, page 1`, (/** @type {any} */ s) => s.listSessionsPage({ query, page: 1, pageSize: PAGE_SIZE })],
      [
        `list ${share}, page 50`,
        (/** @type {any} */ s) => s.listSessionsPage({ query, page: 50, pageSize: PAGE_SIZE }),
      ],
      [`list ${share}, cursor`, pageByCursor(query, 6)],
      [`list ${share}, neighbours`, (/** @type {any} */ s) => s.getAdjacentSessions({ query, sessionId: session })],
    ]),
  );
  return {
    "words, every project": (s) => s.recall({ q: "search ranking pipeline", limit: 8 }),
    "words, one project": (s) => s.recall({ q: "search ranking pipeline", projectRoot, limit: 8 }),
    "excerpt of a 1 MB raw record": (s) => s.recall({ q: NEEDLE, limit: 8 }),
    "path of many, every project": (s) => s.recall({ paths: [hot], limit: 8 }),
    "path of many, one project": (s) => s.recall({ paths: [hot], projectRoot, limit: 8 }),
    "path of one, one project": (s) => s.recall({ paths: [cold], projectRoot, limit: 8 }),
    "20 paths, every project": (s) => s.recall({ paths: paths.slice(0, 20), limit: 8 }),
    "folder, one project": (s) => s.recall({ paths: [folder], projectRoot, limit: 8 }),
    "file name, every project": (s) => s.recall({ paths: [name], limit: 8 }),
    "path, Knowledge only": (s) => s.recall({ paths: [hot], types: ["knowledge"], limit: 8 }),
    "context by task": (s) => s.getContext(projectRoot, { task: "Fix the search ranking" }),
    "context by path": (s) => s.getContext(projectRoot, { task: "Fix it", paths: [hot] }),
    "related work": (s) => s.getRelatedWork(session),
    "file history, first page": (s) => s.getFileHistory({ projectRoot, paths: [hot], limit: 20 }),
    "file history, exact": (s) => s.getFileHistory({ projectRoot, paths: [hot], match: "exact", limit: 20 }),
    "hotspots, every project": (s) => s.getHotspots({ limit: 20 }),
    "hotspots, one project": (s) => s.getHotspots({ projectId: project.id, limit: 20 }),
    "hotspots by folder": (s) => s.getHotspots({ projectId: project.id, groupBy: "directory", limit: 20 }),
    "hotspots, a year": (s) =>
      s.getHotspots({ projectId: project.id, from: "2025-12-01", to: "2026-11-30", limit: 20 }),
    "Sessions of a hotspot": (s) => s.getHotspotSessions({ projectId: project.id, path: hot, limit: 20 }),
    "graph, every project": (s) => s.getGraph({}),
    "graph, one project": (s) => s.getGraph({ projectId: project.id }),
    "graph path of two files": (s) => s.getGraphPath({ projectId: project.id, from: file(hot), to: file(cold) }),
    "graph path, files of many Sessions": (s) =>
      s.getGraphPath({ projectId: project.id, from: file(hot), to: file(paths[1]), includeDerived: true }),
    "graph path to no such file": (s) =>
      s.getGraphPath({ projectId: project.id, from: file(hot), to: file("no/such.ts") }),
    ...lists,
  };
}

/** @param {number[]} values */
function spread(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (/** @type {number} */ share) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1) };
}

const timed = (/** @type {Question} */ ask, /** @type {any} */ store) => {
  const started = performance.now();
  ask(store);
  return performance.now() - started;
};

function reopen(/** @type {Side} */ side) {
  side.store?.close();
  side.store = openStore(side.build, side.directory, "readers.sqlite");
}

function addLargeRaw(/** @type {any} */ store, /** @type {string} */ projectRoot) {
  const filler = "Synthetic filler line of a long handoff.\n";
  const sections = Array.from(
    { length: 64 },
    (_, index) => `## Part ${index}\n${filler.repeat(LARGE_RAW / 64 / filler.length)}`,
  );
  const saved = store.finalizeSession({
    projectRoot,
    idempotencyKey: "large-raw",
    title: "A large handoff",
    summary: "Synthetic.",
    handoffContent: `${sections.join("\n")}\n## Last\nThe ${NEEDLE} is here.`,
    completedAt: "2026-11-30T12:00:00.000Z",
  });
  if (saved.outcome !== "finalized") throw new Error(saved.outcome);
}

/** The one Session this process writes has an id drawn at random in each file: ids are named alike. */
const known = (/** @type {string} */ text) =>
  text.replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, "id");

function compare(/** @type {readonly Side[]} */ sides, /** @type {Question} */ ask, /** @type {number} */ rounds) {
  /** @type {number[][]} */
  const cold = sides.map(() => []);
  /** @type {number[][]} */
  const hot = sides.map(() => []);
  const inTurn = (/** @type {number} */ round) => (round % 2 ? [0, 1] : [1, 0]);
  for (let round = 0; round < COLD_RUNS; round += 1) {
    for (const at of inTurn(round)) {
      reopen(sides[at]);
      cold[at].push(timed(ask, sides[at].store));
    }
  }
  const probed = sides.map(({ build, store }) => build.withReadProbe(store.databaseHandle, () => ask(store)));
  for (let round = 0; round < rounds; round += 1)
    for (const at of inTurn(round)) hot[at].push(timed(ask, sides[at].store));
  const [answers, work] = [
    probed.map(({ value }) => known(answerText(value))),
    probed.map(({ totals }) => ({ steps: totals.vmSteps, rows: totals.rows })),
  ];
  const side = (/** @type {number} */ at) => ({ ...work[at], cold: spread(cold[at]), hot: spread(hot[at]) });
  return { same: answers[0] === answers[1], new: side(0), old: side(1) };
}

const [newRoot, newDirectory, oldRoot, oldDirectory, rounds] = process.argv.slice(2);
const sides = await Promise.all(
  [
    [newRoot, newDirectory],
    [oldRoot, oldDirectory],
  ].map(async ([root, directory]) => ({ build: await loadBuild(root), directory: join(directory), store: undefined })),
);
for (const side of sides) reopen(side);
const asked = subjects(sides[0].store.databaseHandle);
for (const { store } of sides) addLargeRaw(store, asked.project.root);
const report = Object.fromEntries(
  Object.entries(questions(asked)).map(([name, ask]) => [name, compare(sides, ask, Number(rounds))]),
);
for (const { store } of sides) store.close();
console.log(JSON.stringify(report));
