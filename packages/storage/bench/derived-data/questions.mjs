/*
 * The readers of derived data, asked with random words, paths and records of a history (histories.mjs). A list is walked
 * to its end by pages and by cursors.
 */

/** @typedef {(what: string, call: (store: any) => unknown) => string} Read */
/** @typedef {ReturnType<typeof import("./world.mjs").randomOf>} Random */
/** @typedef {{ words: string[], files: string[], projects: Array<{ id: string, root: string }>, sessions: string[] }} World */

const PAGE = 5;
const LONGEST_WALK = 60;
const MONTH = { from: "2026-11-01", to: "2026-11-30" };

const parsed = (/** @type {string} */ answer) => (answer.startsWith("throw") ? {} : JSON.parse(answer));

/**
 * Every page of `call` after `cursor`, each from the cursor of the one before.
 * @param {Read} read
 * @param {string} what
 * @param {(store: any, cursor: { cursor?: string }) => unknown} call
 * @param {string} [cursor]
 */
function walk(read, what, call, cursor) {
  for (let page = 0; page < LONGEST_WALK; page += 1) {
    const from = cursor === undefined ? {} : { cursor };
    cursor = parsed(read(what, (store) => call(store, from))).completeness?.nextCursor;
    if (cursor === undefined) return;
  }
}

function askSearch(/** @type {Random} */ { next, pick, some }, /** @type {World} */ world, /** @type {Read} */ read) {
  const home = pick(world.projects);
  const q = next(3) ? pick(world.words) : `${pick(world.words)} ${pick(world.words)}`;
  const paths = [pick(world.files), ...some(3, () => pick(world.files))];
  const scope = next(2) ? { projectRoot: home.root } : {};
  const typed = { ...scope, ...pick([{}, { types: ["session"] }, { types: ["knowledge"] }]) };
  const name = pick(["index.ts", "a.ts", "c.ts", "f43.ts", "b.ts"]);
  const limit = 1 + next(20);
  read("words", (store) => store.recall({ q, limit, ...typed }));
  read("words in a month", (store) => store.recall({ q, ...MONTH, ...scope }));
  read("search", (store) => store.search(q));
  read("search for an Agent", (store) => store.searchForAgent(q, scope.projectRoot));
  read("paths", (store) => store.recall({ paths, limit: 20, ...typed }));
  read("one path", (store) => store.recall({ paths: [paths[0]], limit: 20 }));
  read("paths and words", (store) => store.recall({ q, paths, limit: 20, ...scope }));
  read("file name", (store) => store.recall({ paths: [name], limit: 20, ...scope }));
  read("file name in words", (store) => store.recall({ q: `where is ${name}`, limit: 20, ...scope }));
  read("context by path", (store) => store.getContext(home.root, { task: q, paths }));
  read("context, inferred paths", (store) => store.getContext(home.root, { task: `${q} ${paths[0]}` }));
  read("Knowledge", (store) => store.searchKnowledgeForAgent({ q, ...scope }));
}

function askPaths(/** @type {Random} */ { next, pick, some }, /** @type {World} */ world, /** @type {Read} */ read) {
  const home = pick(world.projects);
  const paths = [pick(world.files), ...some(3, () => pick(world.files))];
  const scope = next(2) ? { projectRoot: home.root } : {};
  for (const id of [pick(world.sessions), world.sessions.at(-1)]) {
    if (id !== undefined) read("related work", (store) => store.getRelatedWork(id));
  }
  read("hotspots", (store) => store.getHotspots({ ...scope, limit: 50 }));
  read("hotspots by folder", (store) => store.getHotspots({ groupBy: "directory", ...MONTH }));
  walk(read, "Sessions of a hotspot", (store, cursor) =>
    store.getHotspotSessions({ projectId: home.id, path: paths[0], limit: 3, ...cursor }),
  );
  const match = pick([{}, { match: "key" }, { match: "exact" }]);
  const history = (/** @type {any} */ store, /** @type {object} */ asked) =>
    store.getFileHistory({ projectRoot: home.root, limit: 1, ...match, ...asked });
  // The first answer has every path, each with a cursor for the older Sessions of that path alone.
  for (const { path, recent } of parsed(read("file history", (store) => history(store, { paths }))).files ?? []) {
    const older = (/** @type {any} */ store, /** @type {object} */ from) => history(store, { paths: [path], ...from });
    const { nextCursor } = recent.completeness;
    if (nextCursor) walk(read, "older Sessions of a file", older, nextCursor);
  }
}

function askGraph(/** @type {Random} */ { next, pick }, /** @type {World} */ world, /** @type {Read} */ read) {
  const home = pick(world.projects);
  const file = () => `file:${home.id}:${pick(world.files)}`;
  const from = next(3) ? file() : `session:${pick(world.sessions)}`;
  const query = { projectId: home.id, from, to: file(), ...(next(2) ? { includeDerived: true } : {}) };
  const scope = next(2) ? { projectId: home.id } : {};
  read("graph", (store) => store.getGraph(scope));
  read("graph path", (store) => store.getGraphPath(query));
}

function askList(/** @type {Random} */ { next, pick }, /** @type {World} */ world, /** @type {Read} */ read) {
  const filter = {
    query: pick([...world.words, "a", "src/a", "eta gam", "查詢", "%", "_", "LPHA"]),
    ...(next(2) ? { projectId: pick(world.projects).id } : {}),
    ...(next(3) ? {} : { includeVoided: true }),
  };
  let pages = 1;
  for (let page = 1; page <= pages; page += 1) {
    const answer = read("list by pages", (store) => store.listSessionsPage({ ...filter, page, pageSize: PAGE }));
    pages = parsed(answer).pageInfo?.totalPages ?? 0;
  }
  walk(read, "list by cursors", (store, cursor) => store.listSessionsByCursor(filter, { limit: PAGE, ...cursor }));
  const sessionId = pick(world.sessions);
  if (sessionId === undefined) return;
  read("neighbours in the list", (store) => store.getAdjacentSessions({ ...filter, sessionId }));
  read("one Session", (store) => store.getSessionDetail(sessionId));
}

export function askAll(/** @type {Random} */ random, /** @type {World} */ world, /** @type {Read} */ read) {
  askSearch(random, world, read);
  askPaths(random, world, read);
  askGraph(random, world, read);
  askList(random, world, read);
}
