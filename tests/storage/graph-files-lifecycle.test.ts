// The counts per file name (#659) across processes: two that write and sweep at once, and an upgrade whose rebuild is
// killed half way. The graph's totals are what the Sessions' lists give throughout, from the kept counts or without them.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { projectionStanding } from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { endChildren } from "../helpers/end-children.js";
import { totalsOfFacts } from "../helpers/graph-totals-truth.js";
import { all, run } from "../helpers/projector-toy.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { closeStore, openStore, settle, type Opened } from "../helpers/session-paths-world.js";
import { letPass } from "../helpers/waits.js";

const ROOT = resolve(import.meta.dirname, "../..");
const WORKER = join(ROOT, "tests/helpers/graph-files-worker.ts");
const loader = pathToFileURL(createRequire(join(ROOT, "apps/server/package.json")).resolve("tsx/esm")).href;

const children: ChildProcess[] = [];
const open: Opened[] = [];
afterEach(async () => {
  await endChildren(children);
  for (const opened of open.splice(0)) closeStore(opened);
});

function worker(...args: string[]) {
  const child = spawn(process.execPath, ["--import", loader, WORKER, ...args], { stdio: ["pipe", "pipe", "inherit"] });
  children.push(child);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return { child, line: async () => (await lines.next()).value as string, go: () => child.stdin.write("go\n") };
}

function world(): Opened & { file: string; root: string } {
  const opened = openStore();
  open.push(opened);
  const root = join(opened.directory, "project");
  mkdirSync(root);
  opened.store.updateProject(opened.store.addProject("Synthetic project", root).id, { status: "tracked" });
  return { ...opened, file: join(opened.directory, "w.sqlite"), root };
}

function totals(store: WorkIntelligenceStore) {
  const graph = store.getGraph({});
  if (graph.outcome !== "graph") throw new Error(graph.outcome);
  const { totalNodes, totalEdges, totalNodesByKind } = graph;
  return { totalNodes, totalEdges, totalNodesByKind };
}

/** The kept totals against the lists, one row per project. */
function expectKeptCounts(db: DatabaseSync): void {
  const kept =
    "SELECT p.id AS project_id, files, edges FROM graph_file_totals JOIN projects p ON p.walk_seq = project ORDER BY 1";
  const facts = `SELECT s.project_id, COUNT(DISTINCT f.value) AS files, COUNT(*) AS edges
    FROM sessions s, json_each(s.changed_files_json) f WHERE s.voided_at IS NULL GROUP BY 1 ORDER BY 1`;
  expect(all(db, kept)).toEqual(all(db, facts));
}

it("two processes that write and sweep at once keep every entry once, and each read in between is exact", async () => {
  const { store, db, file, root } = world();
  settle(db, SESSION_PATHS);
  const writers = ["left", "right"].map((name) => worker("write", file, root, name));
  for (const writer of writers) expect(await writer.line()).toBe("open");
  for (const writer of writers) writer.go();
  let writing = true;
  const done = Promise.all(writers.map((writer) => writer.line())).then((lines) => {
    writing = false;
    return lines;
  });
  const sizes = new Set<number>();
  // A read-only store catches nothing up, so its answer can be asked inside a transaction.
  const reader = new WorkIntelligenceStore(file, { mode: "read-only", expectedSchemaVersion: LATEST_SCHEMA_VERSION });
  while (writing) {
    // One snapshot for both: the other processes go on writing.
    reader.databaseHandle.exec("BEGIN");
    const [answered, facts] = [totals(reader), totalsOfFacts(reader.databaseHandle)];
    reader.databaseHandle.exec("COMMIT");
    expect(answered).toEqual(facts);
    sizes.add(facts.totalNodesByKind.session);
    await letPass(5, "the writing process commits between two reads");
  }
  reader.close();
  expect(await done).toEqual(["done", "done"]);
  // The reads were made while Sessions arrived, not only before or after.
  expect(sizes.size).toBeGreaterThan(3);
  settle(db, SESSION_PATHS);
  expect(totalsOfFacts(db).totalNodesByKind.session).toBe(120);
  expect(totals(store)).toEqual(totalsOfFacts(db));
  expectKeptCounts(db);
}, 60_000);

it("an upgrade killed in the middle of its rebuild gives exact totals before, and the same rows after", async () => {
  const { store, db, file, root, directory } = world();
  for (let index = 0; index < 60; index += 1) {
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `k${index}`,
      title: `Session ${index}`,
      summary: "Synthetic.",
      changedFiles: ["src/shared.ts", `src/${index % 9}.ts`],
    });
  }
  settle(db, SESSION_PATHS);
  // As version 1.8's schema 77 left it: the projection's first version, without the counts per name.
  undoMigrationsAfter(db, 77);
  run(db, "UPDATE projection_state SET version = 1 WHERE name = 'session_paths'");
  store.close();
  open.splice(0);

  const upgrade = worker("rebuild", file);
  for (let slice = 0; slice < 3; slice += 1) {
    expect(await upgrade.line()).toBe("slice");
    if (slice < 2) upgrade.go();
  }
  const exited = once(upgrade.child, "exit");
  upgrade.child.kill("SIGKILL");
  await exited;

  const again = openStore(directory);
  open.push(again);
  expect(all(again.db, "SELECT version FROM schema_migrations WHERE version = 78")).toHaveLength(1);
  // The build stopped between its first and its last Session.
  const built = all<{ n: number }>(again.db, "SELECT COUNT(*) AS n FROM session_path_sets")[0]!.n;
  expect(built).toBeGreaterThan(0);
  expect(built).toBeLessThan(60);
  expect(projectionStanding(again.db, { projection: SESSION_PATHS })).toMatchObject({
    version: SESSION_PATHS.version,
    building: true,
  });
  expect(totals(again.store)).toEqual(totalsOfFacts(again.db));
  settle(again.db, SESSION_PATHS);
  expect(totals(again.store)).toEqual(totalsOfFacts(again.db));
  expectKeptCounts(again.db);
}, 60_000);
