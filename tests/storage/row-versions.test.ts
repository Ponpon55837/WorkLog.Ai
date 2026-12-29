// How often each computer changed a row (`vv`, #659): the triggers count, a file carries the counts, and nothing else
// writes them.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  joinVersions,
  parseVersionVector,
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_LOCAL_ONLY_COLUMNS,
  VERSIONED_TABLES,
  type VersionedTable,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { PROJECT_DATA_FIELDS } from "../../packages/storage/src/project-data-fields.js";
import { sameChoices, sameStates, uncomparedColumns } from "../../packages/storage/src/project-data-row-verdict.js";
import { versionChangedSql } from "../../packages/storage/src/row-versions.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { copySample } from "../helpers/sample-copy.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";

const STORAGE = join(import.meta.dirname, "../../packages/storage/src");
const SAMPLE = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

const authorOf = (db: DatabaseSync) =>
  (db.prepare("SELECT author FROM change_revisions").get() as { author: string }).author;
const versionOf = (db: DatabaseSync, table: string, id: string) =>
  JSON.parse((db.prepare(`SELECT vv FROM ${table} WHERE id = ?`).get(id) as { vv: string }).vv) as Record<
    string,
    number
  >;

/** Every vector of a database, by table and row. */
const versionsOf = (db: DatabaseSync) =>
  Object.fromEntries(
    VERSIONED_TABLES.map((table) => [table, db.prepare(`SELECT id, vv FROM ${table} ORDER BY id`).all()]),
  );

/** A database with one row in a table and no rule but the stamps': any value can be written. */
function oneRow(table: VersionedTable): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  undo.push(() => db.close());
  initializeWorkIntelligenceDatabase(db, ":memory:");
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
  const triggers = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? AND name NOT LIKE 'trg_stamp_%' AND name NOT LIKE 'trg_queue_%'",
    )
    .all(table) as Array<{ name: string }>;
  for (const { name } of triggers) db.exec(`DROP TRIGGER ${name}`);
  const columns = (
    db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number; dflt_value: unknown }>
  ).filter(({ name, notnull, dflt_value }) => name !== "id" && notnull === 1 && dflt_value === null);
  db.exec(
    `INSERT INTO ${table} (id${columns.map(({ name }) => `, ${name}`).join("")}) VALUES ('row'${", 'a'".repeat(columns.length)})`,
  );
  return db;
}

describe.each(VERSIONED_TABLES)("the count of changes to %s", (table) => {
  const fields: Readonly<Record<string, string | { kind: string }>> = PROJECT_DATA_FIELDS[table];
  const local = PROJECT_DATA_LOCAL_ONLY_COLUMNS[table] ?? [];

  it("moves once with a value of the content and with nothing else", () => {
    const db = oneRow(table);
    const author = authorOf(db);
    let count = 1;
    expect(versionOf(db, table, "row")).toEqual({ [author]: count });
    for (const column of [...PROJECT_DATA_EXPORT_COLUMNS[table], ...local]) {
      const field = fields[column] ?? "local";
      const kind = typeof field === "object" ? field.kind : field;
      if (["id", "vv", "walk_seq", "change_seq", "content_seq", "status_overridden"].includes(column)) continue;
      const write = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = 'row'`);
      write.run("first");
      count += Number(["content", "parent", "state", "choice"].includes(kind));
      expect(versionOf(db, table, "row"), `${column} written`).toEqual({ [author]: count });
      write.run("first");
      expect(versionOf(db, table, "row"), `${column} written again`).toEqual({ [author]: count });
      write.run("second");
      // A state is only whether it is there.
      count += Number(["content", "parent", "choice"].includes(kind));
      expect(versionOf(db, table, "row"), `${column} changed`).toEqual({ [author]: count });
      if (kind !== "choice") continue;
      write.run(null);
      expect(versionOf(db, table, "row"), `${column} emptied`).toEqual({ [author]: count });
    }
    expect(count).toBeGreaterThan(1);
  });

  it("counts the columns that an import compares, and no other", () => {
    const columns = PROJECT_DATA_EXPORT_COLUMNS[table].filter((column) => !["id", "project_id", "vv"].includes(column));
    const counted = (column: string) => versionChangedSql(table, [column]) !== "";
    const compared = (column: string) => {
      const [without, present] = [{ [column]: null }, { [column]: "2030-01-01T00:00:00.000Z" }];
      return (
        !uncomparedColumns(table).includes(column) ||
        !sameStates(table, without, present) ||
        !sameChoices(table, { [column]: "one" }, { [column]: "two" })
      );
    };
    expect(columns.filter(compared)).toEqual(columns.filter(counted));
  });
});

describe("what counts as a change", () => {
  it("is not the archive a newer version shows over an active item, and is a person's archive of it", () => {
    const db = oneRow("knowledge");
    db.exec("UPDATE knowledge SET status = 'active'");
    const before = versionOf(db, "knowledge", "row");
    db.exec("UPDATE knowledge SET status = 'archived', status_overridden = 1");
    expect(versionOf(db, "knowledge", "row")).toEqual(before);
    db.exec("UPDATE knowledge SET status = 'active', status_overridden = 0");
    expect(versionOf(db, "knowledge", "row")).toEqual(before);
    db.exec("UPDATE knowledge SET status = 'archived', status_overridden = 1");
    db.exec("UPDATE knowledge SET status = 'archived', status_overridden = 0");
    expect(versionOf(db, "knowledge", "row")).toEqual({ [authorOf(db)]: before[authorOf(db)]! + 1 });
  });

  it("refuses a column that is not classified", () => {
    expect(() => versionChangedSql("sessions", ["title", "mood"])).toThrow(/sessions.mood is not classified/);
  });

  it("is written by the triggers, the upgrade, the import, a change of the drawings and a masking, and nowhere else", () => {
    const writers = readdirSync(STORAGE, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) =>
        /\bvv\s*=(?!=)|["'`]vv["'`]|\bvv\b[^"'`\n]*\) VALUES/.test(readFileSync(join(STORAGE, file), "utf8")),
      )
      .sort();
    expect(writers).toEqual([
      "finalize-drawings.ts",
      "first-versions.ts",
      "project-data-transfer.ts",
      "row-versions.ts",
      "schema-migrations.ts",
    ]);
  });
});

describe("a vector's text", () => {
  it("is read when a database wrote it, and refused otherwise", () => {
    const [one, other] = ["AbCdEfGhIjk", "constructor"];
    expect(parseVersionVector(`{"${one}":1,"${other}":20}`)).toEqual(
      new Map([
        [one, 1],
        [other, 20],
      ]),
    );
    for (const wrong of [
      null,
      1,
      "",
      "[]",
      "null",
      "{}",
      `{"${one}":0}`,
      `{"${one}":-1}`,
      `{"${one}":1.5}`,
      `{"${one}":"1"}`,
      `{"${one}":1,}`,
      `{"${one}":1"${other}":1}`,
      `{"short":1}`,
      `{"${one}":1,"${one}":2}`,
      `{"${one}":1000000000000000}`,
      `${"{".repeat(100_000)}`,
    ])
      expect(parseVersionVector(wrong), String(wrong).slice(0, 40)).toBeUndefined();
  });

  it.each(["-----------", "mmmmmmmmmmm", "zzzzzzzzzzz"])(
    "is one for one vector, whoever changes it first (%s)",
    (author) => {
      const db = oneRow("knowledge");
      db.prepare("UPDATE change_revisions SET author = ?").run(author);
      const others = { AAAAAAAAAAA: 2, nnnnnnnnnnn: 1 };
      db.prepare("UPDATE knowledge SET vv = ?").run(JSON.stringify(others));
      for (const count of [1, 2]) {
        db.prepare("UPDATE knowledge SET title = ?").run(`Title ${count}`);
        const { vv } = db.prepare("SELECT vv FROM knowledge").get() as { vv: string };
        expect(vv).toBe(joinVersions(JSON.stringify(others), JSON.stringify({ [author]: count })));
        expect(versionOf(db, "knowledge", "row")).toEqual({ ...others, [author]: count });
      }
    },
  );

  it("joins to the larger count of each author, whatever the names are", () => {
    const [a, b, c] = ["AAAAAAAAAAA", "constructor", "zzzzzzzzzzz"];
    const left = `{"${c}":2,"${a}":3}`;
    expect(joinVersions(left, `{"${a}":3}`)).toBe(left);
    expect(joinVersions(left, "{}")).toBe(left);
    expect(joinVersions("{}", left)).toBe(`{"${a}":3,"${c}":2}`);
    expect(joinVersions(left, `{"${b}":1,"${a}":5,"${c}":1}`)).toBe(`{"${a}":5,"${b}":1,"${c}":2}`);
  });
});

function machine(projectId?: string) {
  const directory = mkdtempSync(join(tmpdir(), "wi-row-versions-"));
  undo.push(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "root");
  mkdirSync(root);
  const path = join(directory, "work.sqlite");
  const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
  undo.push(() => {
    if (store.databaseHandle.isOpen) store.close();
  });
  projectId ??= store.addProject("Fictional", root).id;
  if (store.databaseHandle.prepare("SELECT 1 FROM projects").get())
    store.updateProject(projectId, { status: "tracked" });
  return { store, db: store.databaseHandle, root, projectId, path };
}
type Machine = ReturnType<typeof machine>;

/** A row in each versioned table but the ones an Agent's request makes. */
function filled(): Machine & { sessionId: string } {
  const m = machine();
  const finalize = (key: string) => {
    const result = m.store.finalizeSession({
      projectRoot: m.root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: "A fictional summary.",
      workSummary: {
        outcomes: ["The valve holds."],
        scope: ["src"],
        decisions: [{ text: "Keep it dry.", origin: "agent_autonomous" }],
        verification: ["Checked."],
        nextSteps: ["Measure the valve."],
      },
      changedFiles: ["src/valve.ts"],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const [sessionId, other] = [finalize("one"), finalize("two")];
  m.store.recordKnowledge({ projectRoot: m.root, idempotencyKey: "k", kind: "gotcha", title: "Valve", body: "Dry." });
  m.store.attachEvidence({ sessionId, kind: "test", reference: "run one", summary: "Passed." });
  m.store.linkSessions({ sessionId, relatedSessionId: other, relation: "related", linked: true });
  for (const table of ["evidence", "session_links", "knowledge", "session_decisions", "outstanding_items"])
    expect(m.db.prepare(`SELECT count(*) AS n FROM ${table}`).get(), table).not.toEqual({ n: 0 });
  return { ...m, sessionId };
}

const fileOf = (from: Machine) => from.store.exportProjectData({ projectIds: [from.projectId] });

function bring(to: Machine, from: Machine, path: ImportPath, bundle = fileOf(from)) {
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const result = to.store.importProjectData(importInputThrough(path, bundle, { remap, strategy: "newer-wins" }));
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}

it("counts a link turned around, which changes nothing but its two ends", () => {
  const { store, db, sessionId } = filled();
  const link = () => db.prepare("SELECT id, session_id, vv FROM session_links").get() as Record<string, string>;
  const { id: other } = db.prepare("SELECT id FROM sessions WHERE id <> ?").get(sessionId) as { id: string };
  store.linkSessions({ sessionId, relatedSessionId: other, relation: "continues", linked: true });
  const before = link();
  store.linkSessions({ sessionId: other, relatedSessionId: sessionId, relation: "continues", linked: true });
  const after = link();
  expect([after.id, after.session_id === before.session_id]).toEqual([before.id, false]);
  expect(JSON.parse(after.vv!)).toEqual({ [authorOf(db)]: JSON.parse(before.vv!)[authorOf(db)] + 1 });
});

it("counts the decision that keeps an automatic link as it is", () => {
  const { store, db, sessionId } = filled();
  db.exec("UPDATE session_links SET changed_at = NULL, relation = 'related'");
  const link = () => db.prepare("SELECT source, changed_at, vv FROM session_links").get() as Record<string, string>;
  const { id: other } = db.prepare("SELECT id FROM sessions WHERE id <> ?").get(sessionId) as { id: string };
  const count = () => JSON.parse(link().vv!)[authorOf(db)] as number;
  const before = count();
  for (let times = 0; times < 2; times += 1) {
    store.linkSessions({ sessionId, relatedSessionId: other, relation: "related", linked: true }, "agent");
    expect([link().source, link().changed_at === null, count()]).toEqual(["agent", false, before + 1]);
  }
});

describe.each(IMPORT_PATHS)("the counts through a file (%s)", (path) => {
  it("are the file's for a row it brings, and stay as they are when it comes again", () => {
    const a = filled();
    const b = machine(a.projectId);
    bring(b, a, path);
    expect(versionsOf(b.db)).toEqual(versionsOf(a.db));
    expect(authorOf(b.db)).not.toBe(authorOf(a.db));
    expect(bring(b, a, path).changed).toBe(false);
    expect(versionsOf(b.db)).toEqual(versionsOf(a.db));
  });

  it("go on where the file's stopped, on both computers", () => {
    const a = filled();
    const b = machine(a.projectId);
    bring(b, a, path);
    const [first, second] = [authorOf(a.db), authorOf(b.db)];
    const before = versionOf(a.db, "sessions", a.sessionId)[first]!;
    b.store.updateSessionTitle({ sessionId: a.sessionId, title: "Fictional, corrected on B" });
    expect(versionOf(b.db, "sessions", a.sessionId)).toEqual({ [first]: before, [second]: 1 });
    bring(a, b, path);
    for (const m of [a, b]) expect(versionOf(m.db, "sessions", a.sessionId)).toEqual({ [first]: before, [second]: 1 });
    expect(bring(b, a, path).changed).toBe(false);
  });

  it("join where both sides changed a row to the same", () => {
    const a = filled();
    const b = machine(a.projectId);
    bring(b, a, path);
    for (const m of [a, b]) m.store.updateSessionTitle({ sessionId: a.sessionId, title: "The same words" });
    expect(Object.keys(versionOf(b.db, "sessions", a.sessionId))).toHaveLength(2);
    const joined = { ...versionOf(b.db, "sessions", a.sessionId), ...versionOf(a.db, "sessions", a.sessionId) };
    // Nothing else is new in either file, and the import is offered all the same (`writesData`).
    for (const [to, from] of [[a, b] as const, [b, a] as const]) {
      const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
      const preview = () =>
        to.store.previewProjectDataImport({ bundle: fileOf(from), remap, strategy: "newer-wins" }).writesData;
      expect(preview()).toBe(true);
      expect(bring(to, from, path).changed).toBe(true);
      expect(preview()).toBe(false);
      expect(bring(to, from, path).changed).toBe(false);
    }
    for (const m of [a, b]) expect(versionOf(m.db, "sessions", a.sessionId)).toEqual(joined);
  });

  it("join on a pair's one row, whatever ID each side gave it", () => {
    const a = filled();
    a.db.exec("DELETE FROM session_links");
    const b = machine(a.projectId);
    bring(b, a, path);
    const [one, other] = (a.db.prepare("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: string }>).map(
      ({ id }) => id,
    );
    for (const m of [a, b])
      m.store.linkSessions({ sessionId: one!, relatedSessionId: other!, relation: "related", linked: true });
    const link = (m: Machine) =>
      m.db.prepare("SELECT id, vv FROM session_links").all() as Array<{ id: string; vv: string }>;
    expect(link(a)[0]!.id).not.toBe(link(b)[0]!.id);
    const joined = joinVersions(link(a)[0]!.vv, link(b)[0]!.vv);
    bring(a, b, path);
    bring(b, a, path);
    for (const m of [a, b]) expect(parseVersionVector(link(m)[0]!.vv)).toEqual(parseVersionVector(joined));
    expect(parseVersionVector(joined)!.size).toBe(2);
    expect(link(a)).toEqual(link(b));
  });

  it("start from what the rows say in a file that has none", () => {
    const a = filled();
    const b = machine(a.projectId);
    const bundle = fileOf(a);
    for (const table of VERSIONED_TABLES) for (const row of bundle.tables[table]!) delete row.vv;
    bring(b, a, path, bundle);
    const started = Object.values(versionsOf(b.db)).flat() as Array<{ vv: string }>;
    expect(started.length).toBeGreaterThan(5);
    for (const { vv } of started)
      expect([...parseVersionVector(vv)!]).toEqual([[expect.not.stringMatching(authorOf(b.db)), 1]]);
  });

  it("are refused when no database wrote them", () => {
    const a = filled();
    const bundle = fileOf(a);
    bundle.tables.sessions![0]!.vv = '{"AbCdEfGhIjk":0}';
    expect(() => bring(machine(a.projectId), a, path, bundle)).toThrow(/vv 不是有效的版本/);
  });
});

describe("a database whose rows go back", () => {
  it("counts under a new author once a deleted project is taken back, and not for any other import", () => {
    const a = filled();
    const b = machine(a.projectId);
    const bundle = fileOf(a);
    const remap = [{ from: canonicalizeProjectRoot(a.root), to: canonicalizeProjectRoot(b.root) }];
    const take = (takeBack: string[]) =>
      b.store.importProjectData({ bundle: structuredClone(bundle), remap, strategy: "newer-wins", takeBack });
    const first = authorOf(b.db);
    take([]);
    b.store.deleteProject(a.projectId, "Fictional");
    take([]);
    expect(authorOf(b.db)).toBe(first);
    take([a.projectId]);
    const second = authorOf(b.db);
    expect(second).not.toBe(first);
    expect(versionsOf(b.db)).toEqual(versionsOf(a.db));
    take([]);
    expect(authorOf(b.db)).toBe(second);
  });

  it("counts under a new author after a restore", () => {
    const a = filled();
    const before = authorOf(a.db);
    const counts = versionsOf(a.db);
    const backup = a.store.createBackup();
    if (!("created" in backup)) throw new Error("no backup");
    a.store.updateSessionTitle({ sessionId: a.sessionId, title: "Gone with the restore" });
    a.store.close();
    const directory = join(a.path, "..", "backups");
    restoreDatabase({
      source: join(directory, backup.created.fileName),
      databasePath: a.path,
      upgradeAllowedAt: databaseName(a.path),
      initializeStaging: (staging) => initializeWorkIntelligenceDatabase(staging, ":memory:"),
      backup: { directory, keep: 5 },
    });
    const db = new DatabaseSync(a.path);
    undo.push(() => db.close());
    expect(versionsOf(db)).toEqual(counts);
    expect(authorOf(db)).not.toBe(before);
    expect(authorOf(db)).toMatch(/^[\w-]{11}$/);
  });
});

describe("migration 96", () => {
  /** The sample as it was before the migration. */
  function before(): DatabaseSync {
    const store = new WorkIntelligenceStore(copySample(SAMPLE).databasePath);
    const path = (store.databaseHandle.prepare("PRAGMA database_list").get() as { file: string }).file;
    store.close();
    const db = new DatabaseSync(path);
    undo.push(() => db.close());
    undoSchemaMigration(db, 96);
    return db;
  }
  const upgrade = (db: DatabaseSync) => applySchemaMigrations(db, { timeHashes: null });

  it("counts every row as changed once, moves no other stamp and gives each database an author of its own", () => {
    const db = before();
    const read = () => ({
      queued: db.prepare("SELECT * FROM record_changes ORDER BY entity_type, entity_id").all(),
      revision: db.prepare("SELECT data_revision, audit_revision FROM change_revisions").get(),
      stamps: db.prepare("SELECT id, walk_seq, change_seq, content_seq FROM sessions ORDER BY id").all(),
    });
    const held = read();
    db.exec("BEGIN IMMEDIATE");
    upgrade(db);
    db.exec("COMMIT");
    expect(read()).toEqual(held);
    const rows = Object.values(versionsOf(db)).flat() as Array<{ vv: string }>;
    expect(rows.length).toBeGreaterThan(5);
    for (const { vv } of rows) expect([...parseVersionVector(vv)!.values()]).toEqual([1]);
    const other = before();
    upgrade(other);
    expect(versionsOf(other)).toEqual(versionsOf(db));
    expect(authorOf(other)).not.toBe(authorOf(db));
  });

  it("leaves nothing when it is interrupted, and is the same upgrade when it runs again", () => {
    const [interrupted, straight] = [before(), before()];
    const schema = (db: DatabaseSync) =>
      db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    const found = schema(interrupted);
    interrupted.exec("BEGIN IMMEDIATE");
    upgrade(interrupted);
    interrupted.exec("ROLLBACK");
    expect(schema(interrupted)).toEqual(found);
    for (const db of [interrupted, straight]) upgrade(db);
    expect(schema(interrupted)).toEqual(schema(straight));
    expect(versionsOf(interrupted)).toEqual(versionsOf(straight));
  });
});
