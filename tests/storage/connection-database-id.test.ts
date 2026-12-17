import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { CONNECTION_IDENTITY_SQL, readConnectionDatabaseId } from "../../packages/storage/src/data-revision-cache.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { keysetScope } from "../../packages/storage/src/query/keyset.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copySample } from "../helpers/sample-copy.js";

// Invariant I_id: a connection reads `change_revisions.database_id` at most once while it is open, because a restore
// swaps the file only under the exclusive name lock, which no open product connection leaves free. The nine rows of the
// advisor's boundary table are one test each; raw connections that rewrite the id stand in for a replaced file.

const stores: WorkIntelligenceStore[] = [];
const connections: DatabaseSync[] = [];
const directories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
  for (const connection of connections.splice(0)) connection.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function directoryOf(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-connection-id-"));
  directories.push(directory);
  return directory;
}

function openStore(path: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return store;
}

function raw(path: string): DatabaseSync {
  const connection = new DatabaseSync(path);
  connection.exec("PRAGMA busy_timeout = 5000");
  connections.push(connection);
  return connection;
}

function closeRaw(db: DatabaseSync): void {
  connections.splice(connections.indexOf(db), 1);
  db.close();
}

function rawWithId(path: string, id: string | undefined): DatabaseSync {
  const db = raw(path);
  db.exec("CREATE TABLE change_revisions (singleton INTEGER PRIMARY KEY, database_id TEXT, data_revision INTEGER)");
  if (id !== undefined) db.exec(`INSERT INTO change_revisions VALUES (1, '${id}', 1)`);
  return db;
}

function setId(path: string, id: string): void {
  const writer = new DatabaseSync(path);
  writer.exec("PRAGMA busy_timeout = 5000");
  writer.exec(`UPDATE change_revisions SET database_id = '${id}'`);
  writer.close();
}

/** `db` with a count of the statements that read the connection's identity (`CONNECTION_IDENTITY_SQL`). */
function counted(db: DatabaseSync): { db: DatabaseSync; reads: () => number } {
  let reads = 0;
  const proxy = new Proxy(db, {
    get(target, key) {
      if (key === "prepare")
        return (sql: string) => {
          if (sql === CONNECTION_IDENTITY_SQL) reads += 1;
          return target.prepare(sql);
        };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { db: proxy, reads: () => reads };
}

describe("a connection reads its database identity at most once (I_id)", () => {
  // 1
  it("a new connection after the file's identity changed reads the new identity, so an old cursor meets a new id", () => {
    const path = join(directoryOf(), "a.sqlite");
    const first = rawWithId(path, "id-a");
    expect(readConnectionDatabaseId(first)).toBe("id-a");
    closeRaw(first);
    setId(path, "id-b");
    expect(readConnectionDatabaseId(raw(path))).toBe("id-b");
  });

  // 2
  it("a restore while the store is open is refused and the identity stays", () => {
    const directory = directoryOf();
    const path = join(directory, "data", "work-intelligence.sqlite");
    const store = openStore(path);
    const before = readConnectionDatabaseId(store.databaseHandle);
    const exported = join(directory, "export.sqlite");
    store.exportTo(exported);
    const restore = () =>
      restoreDatabase({
        source: exported,
        databasePath: path,
        initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
      });
    expect(restore).toThrow(expect.objectContaining({ code: "RESTORE_DATABASE_IN_USE" }));
    expect(readConnectionDatabaseId(store.databaseHandle)).toBe(before);
    expect(store.getChangeToken().databaseId).toBe(before);
  });

  // 3
  it("a second connection's store (standing in for another process) keeps the restore out too", () => {
    const directory = directoryOf();
    const path = join(directory, "data", "work-intelligence.sqlite");
    const first = openStore(path);
    const other = openStore(path);
    const exported = join(directory, "export.sqlite");
    first.exportTo(exported);
    const restore = () =>
      restoreDatabase({
        source: exported,
        databasePath: path,
        initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
      });
    first.close();
    stores.splice(stores.indexOf(first), 1);
    expect(restore).toThrow(expect.objectContaining({ code: "RESTORE_DATABASE_IN_USE" }));
    expect(readConnectionDatabaseId(other.databaseHandle)).toBe(other.getChangeToken().databaseId);
  });

  // 4
  it.skipIf(process.platform === "win32")(
    "a connection that was never under the name lock keeps the identity of the file it opened across a rename",
    () => {
      const directory = directoryOf();
      const path = join(directory, "a.sqlite");
      const replacement = join(directory, "b.sqlite");
      const open = rawWithId(path, "id-old");
      closeRaw(rawWithId(replacement, "id-new"));
      expect(readConnectionDatabaseId(open)).toBe("id-old");
      renameSync(replacement, path);
      // The connection is bound to the file it opened, so its data and its identity are still the old file's.
      expect(readConnectionDatabaseId(open)).toBe("id-old");
      expect(readConnectionDatabaseId(raw(path))).toBe("id-new");
    },
  );

  // 5
  it("inside a transaction the first read is kept: no read of it again, in the transaction or after a rollback", () => {
    const db = rawWithId(join(directoryOf(), "a.sqlite"), "id-a");
    const probe = counted(db);
    db.exec("BEGIN");
    expect(readConnectionDatabaseId(probe.db)).toBe("id-a");
    expect(readConnectionDatabaseId(probe.db)).toBe("id-a");
    expect(probe.reads()).toBe(1);
    db.exec("ROLLBACK");
    expect(readConnectionDatabaseId(probe.db)).toBe("id-a");
    expect(probe.reads()).toBe(1);
  });

  // 6
  it("is filled by the first read that binds a cursor, not by building a store or reading a revision", () => {
    const directory = directoryOf();
    const path = join(directory, "work-intelligence.sqlite");
    const store = openStore(path);
    // What the measuring script does: open the store first, then rewrite the identity from another connection.
    expect(store.getChangeToken().databaseId).not.toBe("seeded");
    setId(path, "seeded");
    expect(store.getChangeToken().databaseId).toBe("seeded");
    expect(readConnectionDatabaseId(store.databaseHandle)).toBe("seeded");
    // The cache is not refreshed behind its back: the file's identity does not change under an open product connection.
    setId(path, "rewritten");
    expect(readConnectionDatabaseId(store.databaseHandle)).toBe("seeded");
    // `getChangeToken` is not served from it.
    expect(store.getChangeToken().databaseId).toBe("rewritten");
  });

  // 7
  it("leaves the revision readers live: they key on the row they read, not on the cached identity", () => {
    const path = join(directoryOf(), "a.sqlite");
    const db = rawWithId(path, "id-a");
    expect(readConnectionDatabaseId(db)).toBe("id-a");
    db.exec("UPDATE change_revisions SET database_id = 'id-b'");
    const row = db.prepare("SELECT database_id AS id FROM change_revisions").get() as { id: string };
    expect(row.id).toBe("id-b");
    expect(readConnectionDatabaseId(db)).toBe("id-a");
  });

  // 8
  it("throws when the database has no identity row, and keeps nothing", () => {
    const db = rawWithId(join(directoryOf(), "a.sqlite"), undefined);
    expect(() => readConnectionDatabaseId(db)).toThrow("The database has no identity.");
    db.exec("INSERT INTO change_revisions VALUES (1, 'id-late', 1)");
    expect(readConnectionDatabaseId(db)).toBe("id-late");
  });

  // 9
  it("works on :memory: databases, one identity per connection", () => {
    const left = new DatabaseSync(":memory:");
    const right = new DatabaseSync(":memory:");
    connections.push(left, right);
    for (const [db, id] of [
      [left, "id-left"],
      [right, "id-right"],
    ] as const) {
      db.exec("CREATE TABLE change_revisions (singleton INTEGER PRIMARY KEY, database_id TEXT, data_revision INTEGER)");
      db.exec(`INSERT INTO change_revisions VALUES (1, '${id}', 1)`);
    }
    const probe = counted(left);
    expect(readConnectionDatabaseId(probe.db)).toBe("id-left");
    expect(readConnectionDatabaseId(probe.db)).toBe("id-left");
    expect(probe.reads()).toBe(1);
    expect(readConnectionDatabaseId(right)).toBe("id-right");
  });

  // The first-page rule survives: a list that ends on its first page never reads the identity, and a walk reads it once.
  it("a walk of cursor pages through a store reads the identity once", () => {
    const directory = directoryOf();
    const root = join(directory, "workspace");
    mkdirSync(root);
    const store = openStore(join(directory, "work-intelligence.sqlite"));
    const project = store.addProject("Walk", root);
    store.updateProject(project.id, { status: "tracked" });
    for (let index = 0; index < 5; index += 1) {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `k-${index}`,
        title: `Session ${index}`,
        summary: `Fictional summary ${index}.`,
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    }
    const db = store.databaseHandle;
    const prepare = db.prepare.bind(db);
    let reads = 0;
    db.prepare = (sql: string) => {
      if (sql.includes("database_id")) reads += 1;
      return prepare(sql);
    };
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = store.listSessionsByCursor({ projectId: project.id }, { limit: 1, cursor });
      if (page.outcome !== "sessions") throw new Error("unexpected refusal");
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
      pages += 1;
    } while (cursor !== undefined && pages < 20);
    expect(pages).toBe(5);
    expect(reads).toBe(1);
  });

  // A scope keeps nothing of its own: a call that checks and writes a cursor, in a transaction or not, reads the
  // identity once, and every later scope of the connection reads it 0 times.
  it("a keyset scope reads the identity by need, once for the connection however many scopes and transactions", () => {
    const db = rawWithId(join(directoryOf(), "a.sqlite"), "id-a");
    const probe = counted(db);
    db.exec("BEGIN");
    const scope = keysetScope(probe.db);
    expect(probe.reads()).toBe(0);
    expect(scope.databaseId).toBe("id-a");
    expect(scope.databaseId).toBe("id-a");
    expect(probe.reads()).toBe(1);
    expect(keysetScope(probe.db).databaseId).toBe("id-a");
    expect(probe.reads()).toBe(1);
    db.exec("ROLLBACK");
    expect(keysetScope(probe.db).databaseId).toBe("id-a");
    expect(probe.reads()).toBe(1);
  });

  // The calls that page inside a read transaction (the graph, the timeline) read it once on a connection that has not
  // yet bound a cursor, then never: before the rule ignored transactions each call read it again.
  it("calls that page inside a read transaction read the identity once for the connection", () => {
    const directory = directoryOf();
    const root = join(directory, "workspace");
    mkdirSync(root);
    const store = openStore(join(directory, "work-intelligence.sqlite"));
    const project = store.addProject("Pages", root);
    store.updateProject(project.id, { status: "tracked" });
    for (let index = 0; index < 4; index += 1) {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `k-${index}`,
        title: `Session ${index}`,
        summary: `Fictional summary ${index}.`,
        changedFiles: [`src/f-${index}.ts`],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    }
    const db = store.databaseHandle;
    const prepare = db.prepare.bind(db);
    let reads = 0;
    db.prepare = (sql: string) => {
      if (sql === CONNECTION_IDENTITY_SQL) reads += 1;
      return prepare(sql);
    };
    const perCall: number[] = [];
    for (const call of [1, 2, 3]) {
      reads = 0;
      const page = store.getGraph({ projectId: project.id, limit: 1 });
      if (page.outcome !== "graph" || !page.nextCursor) throw new Error(`Expected a cut graph page in call ${call}.`);
      perCall.push(reads);
    }
    expect(perCall).toEqual([1, 0, 0]);
  });

  // The rule rests on nothing writing the identity after a connection is open and used. Opening a store runs the
  // migrations, in one transaction for a `:memory:` database, and builds the services; none of it reads the identity
  // (a read there could keep a value a rollback takes back), so it is counted, not argued from the imports.
  it("opening a store reads the identity 0 times: a :memory: database, a new file and every upgrade fixture", () => {
    const reads: string[] = [];
    const prepare = DatabaseSync.prototype.prepare;
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql === CONNECTION_IDENTITY_SQL) reads.push(sql);
      return prepare.call(this, sql);
    });
    const samples = readdirSync(join(import.meta.dirname, "..", "fixtures", "upgrade")).filter((file) =>
      /^schema-\d+\.sqlite$/.test(file),
    );
    expect(samples.length).toBeGreaterThan(10);
    const paths = [
      ":memory:",
      join(directoryOf(), "fresh.sqlite"),
      ...samples.map((file) => copySample(join(import.meta.dirname, "..", "fixtures", "upgrade", file)).databasePath),
    ];
    for (const path of paths) {
      reads.length = 0;
      const store = openStore(path);
      expect(reads, path).toHaveLength(0);
      // The first read after the open reads it once, and it is the file's own.
      expect(readConnectionDatabaseId(store.databaseHandle)).toBe(store.getChangeToken().databaseId);
      expect(reads, path).toHaveLength(1);
    }
  });
});
