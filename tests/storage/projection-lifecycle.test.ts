import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { backupDatabase, inspectDatabaseBackup, restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";
import { rebuildProjectionOn } from "../../packages/storage/src/projector/maintenance.js";
import { isProjectionCurrent } from "../../packages/storage/src/projector/projector.js";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import { spawnBounded } from "../helpers/bounded-process.js";
import { buildProjections } from "../helpers/build-projections.js";
import { IMPORT_PATHS } from "../helpers/import-paths.js";
import { expectProjectionsMatchFacts } from "../helpers/projection-truth.js";
import { lockTestFolder, removeLockTestFolder, withoutWriteAccessTo } from "../helpers/without-write-access.js";
import { everyProject } from "../helpers/every-project.js";

const REPOSITORY = resolve(import.meta.dirname, "../..");
const WORKER = join(REPOSITORY, "tests/helpers/import-process-worker.ts");
const loader = pathToFileURL(createRequire(join(REPOSITORY, "apps/server/package.json")).resolve("tsx/esm")).href;

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) removeLockTestFolder(directory);
});

function folder(): string {
  const directory = lockTestFolder("wi-projection-lifecycle-");
  directories.push(directory);
  return directory;
}

function open(path: string, options: ConstructorParameters<typeof WorkIntelligenceStore>[1] = {}) {
  const store = new WorkIntelligenceStore(path, { backup: { directory: join(path, "..", "backups") }, ...options });
  stores.push(store);
  return store;
}

function shut(store: WorkIntelligenceStore): void {
  stores.splice(stores.indexOf(store), 1);
  store.close();
}

let serial = 0;
function finalize(store: WorkIntelligenceStore, root: string, words: string, files: string[]): string {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `s${(serial += 1)}`,
    title: `${words} title`,
    summary: `${words} summary.`,
    changedFiles: files,
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

/** Two projects with Sessions, a rename, Knowledge, a Knowledge page and one row no rule can read, all projected. */
function world() {
  const directory = folder();
  const path = join(directory, "w.sqlite");
  const store = open(path);
  const project = (name: string) => {
    const root = join(directory, name);
    mkdirSync(root);
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root, name };
  };
  const one = project("one");
  const two = project("two");
  const session = finalize(store, one.root, "heron", ["src/a.ts", "src/b.ts"]);
  const broken = finalize(store, one.root, "egret", ["src/c.ts"]);
  finalize(store, two.root, "plover", ["src/a.ts"]);
  store.updateSessionMetadata({
    sessionId: session,
    changedFiles: ["src/d.ts"],
    changedFilesMode: "merge",
    changedFileChanges: [{ path: "src/d.ts", previousPath: "src/a.ts", status: "renamed" }],
  });
  const recorded = store.recordKnowledge(
    {
      projectRoot: one.root,
      idempotencyKey: `k${(serial += 1)}`,
      kind: "decision",
      title: "heron decision",
      body: "heron body.",
      sessionId: session,
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  store.requestKnowledgePageUpdate({ projectRoot: one.root, slug: "heron-topic", title: "Heron", question: "How?" });
  const read = store.getKnowledgePageContext({ projectRoot: one.root, slug: "heron-topic" });
  if (read.outcome !== "knowledge_page_context" || !("mode" in read)) throw new Error("Expected a full read");
  const saved = store.saveKnowledgePage({
    projectRoot: one.root,
    slug: "heron-topic",
    idempotencyKey: `p${(serial += 1)}`,
    reviewToken: read.reviewToken,
    sections: [{ heading: "Topic", content: "heron page.", sourceSessionIds: [session] }],
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
  const db = store.databaseHandle;
  db.prepare("UPDATE sessions SET changed_files_json = '[' WHERE id = ?").run(broken);
  buildProjections(store);
  const page = db.prepare("SELECT id FROM knowledge_pages").get()!.id as string;
  return { directory, path, store, db, one, two, session, broken, knowledge: recorded.knowledge.id, page };
}
type World = ReturnType<typeof world>;

/** Rows of a projection table, its skips and its walks that hold one of `ids` in any column. */
function rowsNaming(db: DatabaseSync, ids: readonly string[]): string[] {
  return DERIVED_TABLES.filter((table) => table !== "record_changes").flatMap((table) =>
    db
      .prepare(`SELECT * FROM ${table}`)
      .all()
      .filter((row) => Object.values(row).some((value) => ids.includes(value as string)))
      .map((row) => `${table} ${JSON.stringify(row)}`),
  );
}

const DELETIONS = [
  {
    name: "a Session",
    code: "session_delete_failed",
    remove(w: World) {
      // Deleted before any slice took the voided Session out: its rows are still there for the deletion to remove.
      w.store.setSessionVoid({ sessionId: w.session, voided: true, reason: "x" });
      w.store.deleteSession(w.session);
      return [w.session];
    },
  },
  {
    name: "a project",
    code: undefined,
    remove(w: World) {
      w.store.deleteProject(w.one.id, w.one.name);
      return [w.one.id, w.session, w.broken, w.knowledge, w.page];
    },
  },
  {
    name: "a Knowledge page",
    code: undefined,
    remove(w: World) {
      w.store.deleteKnowledgePage(w.page);
      return [w.page];
    },
  },
];

const hashOfFile = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

const everyRow = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    return Object.fromEntries(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
        ({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()],
      ),
    );
  } finally {
    db.close();
  }
};

/** Writes that the projections have not applied yet. */
function fallBehind(w: World): void {
  finalize(w.store, w.one.root, "heron later", ["src/later.ts"]);
}

const reads = (store: WorkIntelligenceStore, root: string) => ({
  hotspots: () => store.getHotspots({ projectRoot: root }),
  history: () => store.getFileHistory({ projectRoot: root, paths: ["src/later.ts"] }),
  recall: () => store.recall({ projectRoot: root, q: "heron" }),
});

const completeness = (answer: unknown) => (answer as { completeness: unknown }).completeness;

describe("permanent deletion", () => {
  // A Knowledge page has no rows in either projection: its case only shows that the deletion adds none.
  it.each(DELETIONS)("deleting $name leaves no row of a projection that names it", ({ remove }) => {
    const w = world();
    expect(rowsNaming(w.db, [w.session]).length).toBeGreaterThan(0);
    const gone = remove(w);
    expect(rowsNaming(w.db, gone)).toEqual([]);
    buildProjections(w.store);
    expectProjectionsMatchFacts(w.db);
  });

  // What was permanently deleted stays deleted through an import; a project comes back when it is put back.
  it.each(DELETIONS)("importing the project again after deleting $name keeps the projections true", (deletion) => {
    const w = world();
    // The product's export refuses a list it cannot read, so the unreadable row is mended first.
    w.db.prepare("UPDATE sessions SET changed_files_json = '[\"src/c.ts\"]' WHERE id = ?").run(w.broken);
    const bundle = JSON.parse(JSON.stringify(w.store.exportProjectData({ projectIds: [w.one.id] })));
    const [deleted] = deletion.remove(w);
    w.store.importProjectData({ bundle });
    buildProjections(w.store);
    expect(rowsNaming(w.db, [deleted === w.one.id ? w.session : deleted!])).toEqual([]);
    expectProjectionsMatchFacts(w.db);
    w.store.importProjectData({ bundle, takeBack: [w.one.id] });
    buildProjections(w.store);
    const back = deletion.name === "a project";
    expect(rowsNaming(w.db, [deleted === w.one.id ? w.session : deleted!]).length > 0).toBe(back);
    expectProjectionsMatchFacts(w.db);
  });

  it.each(DELETIONS)(
    "deleting $name is refused whole when the search projection is stored at a higher version",
    ({ remove, code }) => {
      const w = world();
      w.db.exec("UPDATE projection_state SET version = version + 1 WHERE name = 'search'");
      if (code) w.store.setSessionVoid({ sessionId: w.session, voided: true, reason: "x" });
      const before = rowsNaming(w.db, [w.one.id, w.session, w.page]);
      const facts = () =>
        [
          "projects",
          "sessions",
          "knowledge",
          "knowledge_pages",
          "session_path_sets",
          "session_paths",
          "path_stats",
          "graph_file_totals",
          "search_documents",
        ].map((table) => w.db.prepare(`SELECT * FROM ${table}`).all());
      const held = facts();
      expect(() => (code ? w.store.deleteSession(w.session) : remove(w))).toThrow(
        code ? expect.objectContaining({ code }) : Error,
      );
      expect(facts()).toEqual(held);
      expect(rowsNaming(w.db, [w.one.id, w.session, w.page])).toEqual(before);
    },
  );
});

describe("export", () => {
  it("carries no derived table and is the same bytes before and after a rebuild", () => {
    const w = world();
    w.db.prepare("UPDATE sessions SET changed_files_json = '[\"src/c.ts\"]' WHERE id = ?").run(w.broken);
    buildProjections(w.store);
    fallBehind(w);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-01T00:00:00.000Z") });
    const exported = () => JSON.stringify(w.store.exportProjectData(everyProject(w.store)));
    const behind = exported();
    const carried = Object.keys((JSON.parse(behind) as { tables: object }).tables);
    expect(carried.filter((table) => (DERIVED_TABLES as readonly string[]).includes(table))).toEqual([]);
    for (const projection of PROJECTIONS) rebuildProjectionOn(w.db, projection);
    expect(exported()).toBe(behind);
  });
});

describe("restore and read-only reads", () => {
  it("a restored database answers as being built, then as complete, and matches its facts", () => {
    const w = world();
    fallBehind(w);
    const directory = join(w.directory, "backups");
    const made = backupDatabase(w.db, w.path, { directory }).created;
    shut(w.store);
    restoreDatabase({
      source: join(directory, made.fileName),
      databasePath: w.path,
      upgradeAllowedAt: databaseName(w.path),
      initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"),
      backup: { directory },
    });
    const restored = open(w.path);
    for (const read of Object.values(reads(restored, w.one.root))) {
      expect(completeness(read())).toMatchObject({ state: "pending", reason: "rebuilding" });
    }
    buildProjections(restored);
    expect(completeness(restored.getFileHistory({ projectRoot: w.two.root, paths: ["src/a.ts"] }))).toEqual({
      state: "complete",
    });
    expectProjectionsMatchFacts(restored.databaseHandle);
  });

  it("previewing a restore writes nothing to the source", () => {
    const w = world();
    fallBehind(w);
    const directory = join(w.directory, "backups");
    const source = join(directory, backupDatabase(w.db, w.path, { directory }).created.fileName);
    const before = hashOfFile(source);
    expect(inspectDatabaseBackup(source, { full: true, integrity: true }).status).toBe("ok");
    expect(hashOfFile(source)).toBe(before);
  });

  it.each([
    { name: "a read-only store", protect: false },
    { name: "a read-only store of a file this user cannot write", protect: true },
  ])("$name says it is behind and writes nothing", ({ protect }) => {
    const w = world();
    fallBehind(w);
    shut(w.store);
    const before = hashOfFile(w.path);
    const read = () => {
      const reader = open(w.path, { mode: "read-only", expectedSchemaVersion: LATEST_SCHEMA_VERSION });
      for (const answer of Object.values(reads(reader, w.one.root))) {
        expect(completeness(answer())).toMatchObject({ state: "pending", reason: "behind" });
      }
      expect(reader.search("heron", w.one.root)).not.toEqual([]);
      reader.startProjectionSweep();
      shut(reader);
    };
    if (protect) withoutWriteAccessTo(w.directory, [w.path], read);
    else read();
    expect(hashOfFile(w.path)).toBe(before);
  });

  // SQLITE_FULL and SQLITE_READONLY, as on a full disk and on a file that turned read-only under an open store.
  it.each([
    [
      "cannot grow",
      (db: DatabaseSync) => {
        const { page_count: pages } = db.prepare("PRAGMA page_count").get() as { page_count: number };
        db.exec(`PRAGMA max_page_count = ${pages}`);
      },
    ],
    ["cannot be written", (db: DatabaseSync) => db.exec("PRAGMA query_only = ON")],
  ])("reads what the index holds, and says it is behind, when the database %s", (_name, limit) => {
    const w = world();
    for (let i = 0; i < 20; i += 1) {
      const files = Array.from({ length: 200 }, (_, file) => `src/later/${i}/${file}-${"x".repeat(60)}.ts`);
      finalize(w.store, w.one.root, `heron later ${i}`, files);
    }
    limit(w.db);
    for (const answer of Object.values(reads(w.store, w.one.root))) {
      expect(completeness(answer())).toMatchObject({ state: "pending", reason: "behind" });
    }
    // The requests it would have marked as timed out are left for later.
    expect(() => w.store.getContext(w.one.root)).not.toThrow();
  });

  it("an open store whose database became a newer schema says it is behind and writes no row", () => {
    const w = world();
    fallBehind(w);
    const newer = new DatabaseSync(w.path, { timeout: 5000 });
    newer
      .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'later', ?)")
      .run(LATEST_SCHEMA_VERSION + 1, new Date().toISOString());
    newer.close();
    const before = everyRow(w.path);
    for (const answer of Object.values(reads(w.store, w.one.root))) {
      expect(completeness(answer())).toMatchObject({ state: "pending", reason: "behind" });
    }
    expect(everyRow(w.path)).toEqual(before);
  });
});

describe("an import by a process that ends before any slice", () => {
  /** A destination with its own projected rows, and the bundle of another database to import into it. */
  function transfer() {
    const source = world();
    source.db.prepare("UPDATE sessions SET changed_files_json = '[\"src/c.ts\"]' WHERE id = ?").run(source.broken);
    const bundle = join(source.directory, "bundle.json");
    writeFileSync(bundle, JSON.stringify(source.store.exportProjectData(everyProject(source.store))));
    const destination = world();
    shut(destination.store);
    return { bundle, destination };
  }
  const run = (mode: string, database: string, bundle: string, path: string) =>
    spawnBounded(process.execPath, ["--import", loader, WORKER, mode, database, bundle, path]);
  const sessions = (db: DatabaseSync) => db.prepare("SELECT COUNT(*) AS n FROM sessions").get()!.n;
  const current = (db: DatabaseSync) => PROJECTIONS.every((projection) => isProjectionCurrent(db, projection));

  it.each(IMPORT_PATHS)("the %s path leaves changes that a later process applies to the facts", (path) => {
    const { bundle, destination } = transfer();
    const result = run("finish", destination.path, bundle, path);
    expect(result.status, result.stderr).toBe(0);
    const store = open(destination.path);
    expect(sessions(store.databaseHandle)).toBe(6);
    expect(current(store.databaseHandle)).toBe(false);
    buildProjections(store);
    expectProjectionsMatchFacts(store.databaseHandle);
  });

  it.each(IMPORT_PATHS)("the %s path killed inside the import leaves neither rows nor changes of it", (path) => {
    const { bundle, destination } = transfer();
    const result = run("kill", destination.path, bundle, path);
    // Killed by its own trigger, not ended by an error of the import. Windows has no signal to report.
    if (process.platform === "win32") expect([result.status === 0, result.stderr]).toEqual([false, ""]);
    else expect(result.signal).toBe("SIGKILL");
    const store = open(destination.path);
    const db = store.databaseHandle;
    expect(sessions(db)).toBe(3);
    buildProjections(store);
    expectProjectionsMatchFacts(db);
  });
});
