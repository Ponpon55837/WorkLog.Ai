// node docs/experiments/p26-path-tails/run-cost.mjs --tier=S : D, file size, write and import steps, query steps
import console from "node:console";
import process from "node:process";
import { flag } from "./flags.mjs";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SearchRepository } from "../../../packages/storage/dist/search-repository.js";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { copier, pathAt, templateRow } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { database } from "./data.mjs";
import { measure } from "./meter.mjs";
import { TRIGGER_SQL, TailsRepository, attach, install, settings } from "./tails.mjs";

const tier = flag("tier", "S");
const HOT = 10_000;
const source = await database(tier, console.log);
const directory = mkdtempSync(join(tmpdir(), "p26-path-tails-cost-"));
const file = join(directory, "data.sqlite");
copyFileSync(source, file);
attach();
// Nothing of the experiment runs in the "before" half, not even its question whether the table exists.
settings.mode = "none";
console.log(
  `tier ${tier}, node ${process.version}, SQLite ${process.versions.sqlite}, ${process.platform} ${process.arch}`,
);

const print = (title, rows) => {
  const columns = Object.keys(rows[0]);
  console.log(`\n${title}\n\n| ${columns.join(" | ")} |\n|${columns.map(() => " --- |").join("")}`);
  for (const row of rows)
    console.log(`| ${columns.map((column) => row[column]?.toLocaleString?.("en") ?? "").join(" | ")} |`);
};

const store = new WorkIntelligenceStore(file, { backup: { directory: join(directory, "backups") } });
const { db } = store;
db.exec("PRAGMA synchronous = OFF");

/* A project of 10,000 Sessions that all changed src/index.ts, and one where each changed an index.ts of its own. */
const projects = {};
for (const [name, path] of [
  ["hot-one", () => "src/index.ts"],
  ["hot-each", (index) => `packages/p${index}/index.ts`],
]) {
  const root = join(directory, name);
  mkdirSync(root);
  const { id } = store.addProject(name, root);
  store.updateProject(id, { status: "tracked" });
  projects[name] = id;
  const template = templateRow(db, "SELECT * FROM sessions WHERE id = 's-0-1'");
  const add = copier(db, "sessions", { ...template, project_id: id, changed_files_provenance_json: "[]" });
  db.exec("BEGIN");
  for (let index = 0; index < HOT; index += 1) {
    const at = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
    add({
      id: `${name}-${index}`,
      idempotency_key: `${name}-${index}`,
      completed_at: at,
      created_at: at,
      updated_at: at,
      content_updated_at: at,
      changed_files_json: JSON.stringify([path(index)]),
    });
  }
  db.exec("COMMIT");
}
store.syncSearchIndex();
projects.largest = db.prepare("SELECT project_id FROM sessions WHERE id = 's-0-1'").get().project_id;

const root = join(directory, "written");
mkdirSync(root);
projects.written = store.addProject("written", root).id;
store.updateProject(projects.written, { status: "tracked" });

let serial = 0;
/** Steps to index one document: the sync alone, which is all the table adds to. */
function indexing(write) {
  store.syncSearchIndex();
  write();
  const { steps, ms } = measure(() => store.syncSearchIndex());
  return { steps, ms };
}
const finalize = (target, projectRoot, files) => {
  const key = `written-${(serial += 1)}`;
  const { session } = target.finalizeSession({
    projectRoot,
    idempotencyKey: key,
    title: "Written Session",
    summary: "Synthetic.",
    completedAt: "2026-11-01T00:00:00.000Z",
    changedFiles: files,
    verification: { status: "passed" },
  });
  return session.id;
};

/** A bundle of 1,000 Sessions with 20 files each, for a project of its own per call. */
function bundleFor(name) {
  const imported = join(directory, name);
  mkdirSync(imported);
  const other = new WorkIntelligenceStore(":memory:");
  const { id } = other.addProject(name, imported);
  other.updateProject(id, { status: "tracked" });
  const first = finalize(other, imported, ["a.ts"]);
  const add = copier(other.db, "sessions", templateRow(other.db, "SELECT * FROM sessions WHERE id = ?", first));
  for (let index = 0; index < 999; index += 1) {
    const files = Array.from({ length: 20 }, (_, at) => pathAt((index * 37 + at * 101) % 20_000));
    add({
      id: `${name}-${index}`,
      idempotency_key: `${name}-${index}`,
      changed_files_json: JSON.stringify(files),
      changed_files_provenance_json: "[]",
    });
  }
  const bundle = JSON.parse(JSON.stringify(other.exportProjectData({ type: "project", projectId: id })));
  other.close();
  // The project itself must exist here at that root.
  store.updateProject(store.addProject(name, imported).id, { status: "tracked" });
  return bundle;
}

function writes(mode) {
  const files = (prefix) => Array.from({ length: 20 }, (_, index) => `${prefix}/area-${index % 4}/file-${index}.ts`);
  const measured = {};
  let id;
  measured["one Session, 20 new paths"] = indexing(() => (id = finalize(store, root, files(`new-${mode}`))));
  measured["one Session, 20 known paths"] = indexing(() => (id = finalize(store, root, files(`new-${mode}`))));
  measured["rewritten, same paths, shared"] = indexing(() =>
    db.prepare("UPDATE sessions SET title = 'x' WHERE id = ?").run(id),
  );
  let sole;
  indexing(() => (sole = finalize(store, root, files(`sole-${mode}`))));
  measured["rewritten, same paths, its own"] = indexing(() =>
    db.prepare("UPDATE sessions SET title = 'x' WHERE id = ?").run(sole),
  );
  measured["20 paths replaced by 20 new"] = indexing(() =>
    db
      .prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?")
      .run(JSON.stringify(files(`other-${mode}`)), sole),
  );
  const bundle = bundleFor(`import-${mode}`);
  store.syncSearchIndex();
  const whole = measure(() => store.importProjectData({ bundle, remap: [] }));
  // The import checks the whole file, which grows with every table, so that part is its own row.
  const checks = [...whole.bySql]
    .filter(([sql]) => /PRAGMA \w*_check/.test(sql))
    .reduce((sum, [, own]) => sum + own, 0);
  measured["import of 1,000 Sessions x 20 files, less the check"] = { steps: whole.steps - checks, ms: whole.ms };
  measured["the integrity check in that import"] = { steps: checks, ms: 0 };
  return measured;
}

const packed = (name) => {
  db.prepare("VACUUM INTO ?").run(join(directory, name));
  const size = statSync(join(directory, name)).size;
  return size;
};

const scopes = { types: undefined, from: undefined, before: undefined };
const accumulatorOf = () => {
  const documents = new Map();
  return [
    documents,
    (type, id, projectId, date) => {
      const key = `${type}:${id}`;
      if (!documents.has(key)) documents.set(key, { type, id, projectId, date, pathScore: 0, matchedPaths: new Set() });
      return documents.get(key);
    },
  ];
};
const stored = pathAt(0);
const queries = [
  ["hot path, exact", stored, "largest"],
  ["cold path with a hot name", "src/area-19/mod-19/file-0.ts", "largest"],
  ["name alone", "file-0.ts", "largest"],
  ["directory in the middle", "mod-7", "largest"],
  ["leaf directory", "src/area-1/mod-2", "largest"],
  ["top directory", "src", "largest"],
  ["longer query", `repo/${stored}`, "largest"],
  ["no match", "nowhere/nothing.ts", "largest"],
  ["hot path, every project", stored, undefined],
  ["no match, every project", "nowhere/nothing.ts", undefined],
  ["index.ts, one path in 10,000 Sessions", "index.ts", "hot-one"],
  ["index.ts, 10,000 paths, one Session each", "index.ts", "hot-each"],
];
const ask = (Repository) =>
  queries.map(([, path, project]) => {
    const repository = new Repository(db);
    const [documents, accumulator] = accumulatorOf();
    const { steps, ms } = measure(() =>
      repository.scorePaths([path], accumulator, { ...scopes, projectId: projects[project], limit: 10 }),
    );
    return { steps, ms, documents, work: repository.pathWork };
  });

const before = { writes: writes("none"), size: packed("before.sqlite"), queries: ask(SearchRepository) };
const built = measure(() => install(db, "code"));
settings.mode = "code";
const after = { size: packed("after.sqlite"), queries: ask(TailsRepository) };
const parts = new DatabaseSync(join(directory, "after.sqlite"));
const partSizes = [
  "exp_path_tails",
  "exp_search_paths_project_path",
  "exp_search_paths_unindexable",
  "search_paths",
  "idx_search_paths_doc",
  "idx_search_paths_basename",
].map((name) => ({
  object: name,
  bytes: parts.prepare("SELECT SUM(pgsize) AS bytes FROM dbstat WHERE name = ? AND aggregate = 1").get(name).bytes,
}));
parts.close();
after.writes = writes("code");
db.exec(TRIGGER_SQL);
settings.mode = "trigger";
const byTrigger = writes("trigger");

const rows = db.prepare("SELECT COUNT(*) AS rows FROM search_paths").get().rows;
const distinct = db
  .prepare("SELECT COUNT(*) AS count FROM (SELECT DISTINCT project_id, path FROM search_paths)")
  .get().count;
print("File size", [
  { file: "before", bytes: before.size, "of before": "100%" },
  { file: "after", bytes: after.size, "of before": `${((after.size / before.size) * 100).toFixed(1)}%` },
]);
print("Parts of the file after (dbstat)", partSizes);
console.log(
  `\n${rows} search_paths rows now, ${distinct} different (project, path), ${built.value} table rows built in ${built.steps} steps, ${Math.round(built.ms)} ms`,
);
print(
  "Write steps (search index sync; the import rows are the whole import and its integrity check)",
  Object.keys(before.writes).map((name) => ({
    write: name,
    before: before.writes[name].steps,
    "code after": after.writes[name].steps,
    "code added": after.writes[name].steps - before.writes[name].steps,
    "trigger after": byTrigger[name].steps,
    "trigger added": byTrigger[name].steps - before.writes[name].steps,
    "ms before/code/trigger": [before.writes[name], after.writes[name], byTrigger[name]]
      .map((one) => one.ms.toFixed(1))
      .join(" / "),
  })),
);
let wrong = 0;
print(
  "Path ranking steps",
  queries.map(([name], index) => {
    const [old, now] = [before.queries[index], after.queries[index]];
    const same =
      old.documents.size === now.documents.size &&
      [...old.documents].every(([key, doc]) => now.documents.get(key)?.pathScore === doc.pathScore);
    if (!same && !now.work.truncated) wrong += 1;
    return {
      query: name,
      before: old.steps,
      after: now.steps,
      "after / before": `${((now.steps / old.steps) * 100).toFixed(1)}%`,
      documents: old.documents.size,
      "documents after": now.documents.size,
      entries: now.work.entries,
      cut: String(now.work.truncated),
      "ms before/after": `${old.ms.toFixed(1)} / ${now.ms.toFixed(1)}`,
    };
  }),
);
console.log(`\nqueries whose answer differs without saying so: ${wrong}`);
store.close();
rmSync(directory, { recursive: true, force: true });
process.exitCode = wrong > 0 ? 1 : 0;
