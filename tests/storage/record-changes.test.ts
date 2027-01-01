import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { PROJECT_DATA_TABLES, type ProjectDataRow } from "../../packages/core/src/index.js";
import { CHANGE_MAP, type ChangeEntry } from "../../packages/storage/src/change-map.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { DATABASE_SCHEMA } from "../../packages/storage/src/database-schema.js";
import { firstVersion } from "../../packages/storage/src/first-versions.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import { runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { buildProjections } from "../helpers/build-projections.js";
import { applyMigrationsThrough } from "../helpers/schema-migration-fixture.js";
import { copySample } from "../helpers/sample-copy.js";
import { changeSeqs, counterOf, seedSessionStampWorld } from "../helpers/session-stamp-world.js";
import { insertProject } from "../helpers/project-rows.js";

const SAMPLE = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");

type Row = Record<string, string | number | null>;
type Operation = "insert" | "update" | "delete";

const TIME = "2026-03-03T00:00:00.000Z";
const LATER = "2026-04-04T00:00:00.000Z";

const entries = (Object.entries(CHANGE_MAP) as Array<[string, readonly ChangeEntry[]]>).filter(
  ([, list]) => list.length > 0,
);

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  initializeWorkIntelligenceDatabase(db, ":memory:");
  return db;
}

const infoOf = (db: DatabaseSync, table: string) =>
  db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
    type: string;
    notnull: number;
    pk: number;
  }>;

/** A row that passes the table's CHECK constraints; its ID columns name rows that need not exist. */
function rowFor(db: DatabaseSync, table: string, id: string): Row {
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(table) as { sql: string };
  const row: Row = {};
  for (const column of infoOf(db, table)) {
    const { name, type } = column;
    // Stamps are the database's, `checkout` takes only a full id or nothing, and a first key comes with an address;
    // a status is overridden only where it is archived.
    if (["walk_seq", "change_seq", "vv", "checkout", "first_idempotency_key", "status_overridden"].includes(name))
      continue;
    const allowed = new RegExp(`\\b${name}\\s+(?:IN\\s*\\(|=\\s*)'([^']*)'`).exec(sql)?.[1];
    if (name === "id") row[name] = id;
    else if (name === "idempotency_key") row[name] = `key-${id}`;
    else if (allowed) row[name] = allowed;
    else if (name.endsWith("_at") || name === "sourced_through") row[name] = TIME;
    else if (/^range_(from|to)$/.test(name)) row[name] = "2026-01-01";
    else if (name.endsWith("_json")) row[name] = "[]";
    else if (type === "INTEGER") row[name] = 1;
    else row[name] = `${name}-${id}`;
  }
  return row;
}

/** Leaves only the queue triggers: the guards refuse writes the product never makes, and the formula covers them too. */
function onlyQueueTriggers(db: DatabaseSync): void {
  for (const { name } of db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name NOT LIKE 'trg_queue_%'")
    .all() as Array<{ name: string }>)
    db.exec(`DROP TRIGGER ${name}`);
  db.exec("PRAGMA foreign_keys = OFF");
}

function insert(db: DatabaseSync, table: string, row: Row): void {
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...Object.values(row),
  );
}

/** Where the page of `seedPage` stands: it has passed what completed at `TIME`, not what completed at `LATER`. */
const PAGE = { projects: ["project_id-r1", "project_id-moved-1"], covered: "2026-03-20T00:00:00.000Z" };
const CITED = ["r1", "session_id-r1", "session_id-moved-0"];

/** Pages that have passed or cite some of the rows the formula writes; nothing of them stays queued. */
function seedPages(db: DatabaseSync): void {
  for (const projectId of PAGE.projects) {
    const page = { ...rowFor(db, "knowledge_pages", `page-${projectId}`), project_id: projectId };
    insert(db, "knowledge_pages", { ...page, covered_through_completed_at: PAGE.covered });
  }
  for (const sessionId of CITED) insert(db, "knowledge_page_sources", { page_id: "page", session_id: sessionId });
  db.exec("DELETE FROM record_changes");
}

/** Whether a page depends on `row` through the conditional entry `type`, said apart from the SQL of the triggers. */
function dependedOn(type: string, id: string, row: Row): boolean {
  if (type === "page_source") return CITED.includes(String(row[id]));
  return PAGE.projects.includes(String(row.project_id)) && PAGE.covered >= String(row.completed_at);
}

/**
 * The queue writes one row event should make, from the formula: owner, input group, or a pointer. The world of these
 * tests holds no row a pointer names.
 */
function expectedOf(
  list: readonly ChangeEntry[],
  primaryKey: string,
  operation: Operation,
  old: Row | null,
  row: Row | null,
): Array<{ type: string; id: string; op: string }> {
  return list.flatMap(({ type, id, columns, of, when }) => {
    const pointed = of ? "delete" : "upsert";
    const writes: Array<{ type: string; id: string; op: string }> = [];
    const add = (value: unknown, op: string) => {
      if (value !== null) writes.push({ type, id: String(value), op });
    };
    const changed = !columns || (operation === "update" && columns.some((column) => old![column] !== row![column]));
    if (when) {
      const judged = operation === "update" && !changed ? [] : [row, old];
      for (const each of judged) if (each && dependedOn(type, id, each)) add(each[id], "input");
      return writes;
    }
    if (columns) {
      if (changed) add(row![id], "input");
      return writes;
    }
    if (operation === "insert") add(row![id], pointed);
    if (operation === "delete") add(old![id], id === primaryKey ? "delete" : pointed);
    if (operation === "update") {
      add(row![id], pointed);
      if (old![id] !== row![id]) add(old![id], pointed);
    }
    return writes;
  });
}

const queueOf = (db: DatabaseSync) =>
  db
    .prepare("SELECT entity_type AS type, entity_id AS id, revision, op FROM record_changes ORDER BY type, id")
    .all()
    .map((each) => ({ ...each }));

describe("record_changes", () => {
  describe.each(entries)("%s", (table, list) => {
    it("queues what the formula says for every write, the latest revision and op in one row per entity", () => {
      const db = database();
      onlyQueueTriggers(db);
      seedPages(db);
      const info = infoOf(db, table);
      const primaryKey = info.find((column) => column.pk)!.name;
      const bound = list.reduce(
        (sum, entry) => sum + (!entry.when && (entry.id === primaryKey || entry.columns) ? 1 : 2),
        0,
      );
      const model = new Map<string, { type: string; id: string; revision: number; op: string }>();
      const stored = () => db.prepare(`SELECT * FROM ${table} WHERE id = 'r1'`).get() as Row | undefined;

      const step = (operation: Operation, write: () => void) => {
        const old = stored() ?? null;
        const before = counterOf(db);
        write();
        const writes = expectedOf(list, primaryKey, operation, old, stored() ?? null);
        expect(counterOf(db)).toBe(before + 1);
        expect(writes.length).toBeLessThanOrEqual(bound);
        for (const each of writes) model.set(`${each.type} ${each.id}`, { ...each, revision: before + 1 });
        expect({ operation, queue: queueOf(db) }).toEqual({
          operation,
          queue: [...model.values()].sort((a, b) => a.type.localeCompare(b.type) || a.id.localeCompare(b.id)),
        });
      };
      const set = (column: string, value: string | number | null) =>
        step("update", () => db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = 'r1'`).run(value));

      const pointers = [...new Set(list.filter((entry) => !entry.columns).map((entry) => entry.id))].filter(
        (column) => column !== primaryKey,
      );
      const grouped = [...new Set(list.flatMap((entry) => entry.columns ?? []))];
      const other = info.find(
        (column) =>
          !column.pk && column.type === "TEXT" && !pointers.includes(column.name) && !grouped.includes(column.name),
      )!.name;

      for (let round = 0; round < 2; round++) {
        step("insert", () => insert(db, table, rowFor(db, table, "r1")));
        for (const column of [other].filter((name) => !/_at$|_json$|^(kind|status|type|relation|period)$/.test(name))) {
          set(column, `changed-${round}`);
        }
        set(primaryKey, "r1");
        for (const column of pointers) {
          set(column, `${column}-moved-${round}`);
          if (!info.find((each) => each.name === column)!.notnull) {
            set(column, null);
            set(column, `back-${round}`);
          }
        }
        for (const column of grouped) {
          const text = column.endsWith("_at") ? LATER : `group-${round}`;
          const isNumber = info.find((each) => each.name === column)!.type === "INTEGER";
          const value = isNumber ? round : column === "status" ? "paused" : text;
          set(column, value);
          set(column, value);
          if (!info.find((each) => each.name === column)!.notnull) {
            set(column, null);
            set(column, value);
          }
        }
        step("delete", () => db.prepare(`DELETE FROM ${table} WHERE id = 'r1'`).run());
      }
      step("insert", () => insert(db, table, rowFor(db, table, "r1")));
      db.close();
    });

    it("skips a row whose ID is NULL, and the write still succeeds", () => {
      const db = database();
      onlyQueueTriggers(db);
      const nullable = [...new Set(list.map((entry) => entry.id))].filter((column) => {
        const info = infoOf(db, table).find((each) => each.name === column)!;
        return !info.notnull;
      });
      for (const column of nullable) {
        db.exec("DELETE FROM record_changes");
        const before = counterOf(db);
        const row = { ...rowFor(db, table, "n1"), [column]: null };
        insert(db, table, row);
        expect(counterOf(db)).toBe(before + 1);
        const others = list.filter((entry) => entry.id !== column);
        expect(queueOf(db).map(({ type, id }) => ({ type, id }))).toEqual(
          expectedOf(others, "id", "insert", null, row).map(({ type, id }) => ({ type, id })),
        );
      }
      const unnamed = new Set<unknown>(list.filter((entry) => nullable.includes(entry.id)).map((entry) => entry.type));
      expect(queueOf(db).filter((row) => unnamed.has(row.type))).toEqual([]);
      db.close();
    });
  });

  it.each([
    { type: "knowledge", of: "knowledge", table: "knowledge_feedback", column: "knowledge_id", own: [] },
    { type: "page_project", of: "projects", table: "sessions", column: "project_id", own: ["session"] },
    { type: "knowledge_page", of: "knowledge_pages", table: "knowledge_page_versions", column: "page_id", own: [] },
  ])(
    "queues a deleted $type as gone, whether it or its row in $table goes first",
    ({ type, of, table, column, own }) => {
      for (const order of [
        [of, table],
        [table, of],
      ]) {
        const db = database();
        onlyQueueTriggers(db);
        insert(db, of, rowFor(db, of, "r1"));
        insert(db, table, { ...rowFor(db, table, "p1"), [column]: "r1" });
        expect(queueOf(db)).toEqual(
          expect.arrayContaining([expect.objectContaining({ type, id: "r1", op: "upsert" })]),
        );
        for (const each of order) db.exec(`DELETE FROM ${each}`);
        const queue = queueOf(db).map((row) => `${String(row.type)} ${String(row.id)} ${String(row.op)}`);
        expect({ order, queue }).toEqual({
          order,
          queue: [`${type} r1 delete`, ...own.map((each) => `${each} p1 delete`)].sort(),
        });
        db.close();
      }
    },
  );

  it("queues cascaded, nulled, upserted and multi-row writes, one counter step for each row", () => {
    const db = database();
    const project = (id: string) => {
      const row = { id, name: id, root_path: `/fictional/${id}`, status: "tracked" };
      insertProject(db, { ...row, created_at: TIME, updated_at: TIME });
    };
    const session = (id: string) =>
      db
        .prepare(
          `INSERT INTO sessions (id, project_id, idempotency_key, title, summary, completed_at, status, created_at)
           VALUES (?, 'p1', ?, ?, 'Saved', ?, 'finalized', ?)`,
        )
        .run(id, `key-${id}`, id, TIME, TIME);
    project("p1");
    session("s1");
    session("s2");
    db.prepare(
      "INSERT INTO work_events (id, session_id, type, summary, occurred_at) VALUES (?, ?, 'note', 'n', ?)",
    ).run("w1", "s1", TIME);
    db.prepare(
      `INSERT INTO knowledge (id, project_id, session_id, idempotency_key, kind, title, body, created_at, updated_at)
       VALUES ('k1', 'p1', 's1', 'k1', 'decision', 't', 'b', ?, ?)`,
    ).run(TIME, TIME);
    const revisionOf = (type: string, id: string) =>
      db.prepare("SELECT revision, op FROM record_changes WHERE entity_type = ? AND entity_id = ?").get(type, id) as
        { revision: number; op: string } | undefined;

    // A stamped insert: the counter moves once, one row is queued, and its revision is the row's walk_seq.
    const before = counterOf(db);
    db.exec("DELETE FROM record_changes");
    session("s3");
    expect(counterOf(db)).toBe(before + 1);
    expect(queueOf(db)).toEqual([
      { type: "page_project", id: "p1", revision: before + 1, op: "upsert" },
      { type: "session", id: "s3", revision: before + 1, op: "upsert" },
    ]);
    expect(db.prepare("SELECT walk_seq FROM sessions WHERE id = 's3'").get()).toMatchObject({ walk_seq: before + 1 });

    db.exec("DELETE FROM record_changes");
    const start = counterOf(db);
    db.exec("UPDATE sessions SET summary = 'Both'");
    expect(counterOf(db)).toBe(start + 3);
    expect(queueOf(db).map((each) => (each as { id: string }).id)).toEqual(["p1", "s1", "s2", "s3"]);

    // The upsert the product makes: a link recorded again takes the update path, and its input columns do not change.
    const upsertLink = (relation: string) =>
      db
        .prepare(
          `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
           VALUES ('l1', 's2', 's3', ?, 'web', ?)
           ON CONFLICT (session_id, related_session_id) DO UPDATE SET relation = excluded.relation`,
        )
        .run(relation, TIME);
    upsertLink("continues");
    const linked = counterOf(db);
    upsertLink("related");
    expect(counterOf(db)).toBe(linked + 1);

    // SET NULL: the Knowledge that cited a deleted Session says it changed; CASCADE: the Session's events go first, so
    // the Session ends as deleted.
    db.exec("DELETE FROM record_changes");
    db.exec("DELETE FROM sessions WHERE id = 's1'");
    expect(revisionOf("session", "s1")?.op).toBe("delete");
    expect(revisionOf("knowledge", "k1")?.op).toBe("upsert");
    expect(db.prepare("SELECT session_id FROM knowledge WHERE id = 'k1'").get()).toMatchObject({ session_id: null });

    db.exec("DELETE FROM record_changes");
    db.exec("DELETE FROM projects WHERE id = 'p1'");
    expect(revisionOf("session", "s2")?.op).toBe("delete");
    expect(revisionOf("knowledge", "k1")?.op).toBe("delete");
    db.close();
  });
});

describe("the upgrade to the change queue", () => {
  it("keeps every row, stamp and counter, queues nothing for what exists, and queues the next write", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(DATABASE_SCHEMA);
    db.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    applyMigrationsThrough(db, 75);
    seedSessionStampWorld(db);
    const read = () => ({
      sessions: db.prepare("SELECT * FROM sessions ORDER BY id").all(),
      counter: counterOf(db),
      changeSeqs: changeSeqs(db),
    });
    const before = read();

    db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(db, { timeHashes: null });
    db.exec("COMMIT");
    // Migration 77 gives the rows that exist `content_seq` 0 (and 92 an empty first key), and the one project the counter's next value.
    // Migration 96 gives each row its first count.
    const added = { content_seq: 0, first_idempotency_key: null };
    const sessions = before.sessions.map((row) => ({
      ...row,
      ...added,
      vv: firstVersion("sessions", row as ProjectDataRow),
    }));
    const counter = before.counter + 1;
    expect(read()).toEqual({ ...before, sessions, counter });
    expect(queueOf(db)).toEqual([]);

    db.exec("UPDATE sessions SET title = 'After' WHERE id = 's2'");
    expect(queueOf(db)).toEqual([
      { type: "page_project", id: "p1", revision: counter + 1, op: "upsert" },
      { type: "session", id: "s2", revision: counter + 1, op: "upsert" },
    ]);
    db.close();
  });
});

describe("what stays in the queue of a database upgraded from 1.7.36", () => {
  it("is at most one row per Session, Knowledge, page and project, however often every table is written", () => {
    const store = new WorkIntelligenceStore(copySample(SAMPLE).databasePath);
    const db = store.databaseHandle;
    try {
      onlyQueueTriggers(db);
      db.exec("PRAGMA ignore_check_constraints = ON");
      const owners: Record<string, string> = {
        session: "sessions",
        knowledge: "knowledge",
        knowledge_page: "knowledge_pages",
      };
      const projectId = String(db.prepare("SELECT id FROM projects LIMIT 1").get()!.id);
      const leftAfter = (round: number) => {
        for (const table of PROJECT_DATA_TABLES) {
          const kept = db.prepare(`SELECT id FROM ${table} WHERE id = 'kept'`).get();
          for (const id of [...(kept ? [] : ["kept"]), `gone-${round}`]) {
            const row = rowFor(db, table, id);
            // What a projection reads is of a project that exists, and an event or a snapshot of a Session that does.
            if (Object.values(owners).includes(table)) row.project_id = projectId;
            if (["work_events", "raw_snapshots"].includes(table)) row.session_id = "kept";
            insert(db, table, row);
          }
          db.exec(`UPDATE ${table} SET id = id`);
          db.exec(`DELETE FROM ${table} WHERE id = 'gone-${round}'`);
        }
        buildProjections(store);
        // Reads that find nothing to do still reclaim, a slice at a time.
        for (let slice = 0; slice < 2; slice++)
          runProjectionSlice(db, PROJECTIONS[0]!, "changes", { maxEntities: 100_000 });
        return queueOf(db) as Array<{ type: string; id: string; op: string }>;
      };
      for (let round = 0; round < 3; round++) {
        const left = leftAfter(round);
        expect(left.filter(({ op }) => op !== "upsert")).toEqual([]);
        for (const [type, table] of Object.entries({ ...owners, page_project: "projects" })) {
          const ids = left.filter((row) => row.type === type).map(({ id }) => id);
          const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
          expect(ids.length, type).toBeGreaterThan(0);
          expect(ids.length, type).toBeLessThanOrEqual(n);
        }
        expect([...new Set(left.map(({ type }) => type))].sort()).toEqual(
          [...Object.keys(owners), "page_project"].sort(),
        );
      }
    } finally {
      store.close();
    }
  });
});

/** Product sources: what may write the database. */
function productSources(): Array<{ path: string; text: string }> {
  const root = join(import.meta.dirname, "../..");
  const files: Array<{ path: string; text: string }> = [];
  for (const group of ["packages", "apps"]) {
    for (const name of readdirSync(join(root, group))) {
      const source = join(root, group, name, "src");
      let paths: string[];
      try {
        paths = readdirSync(source, { recursive: true }) as string[];
      } catch {
        continue;
      }
      for (const path of paths.filter((each) => each.endsWith(".ts"))) {
        files.push({ path: `${group}/${name}/src/${path}`, text: readFileSync(join(source, path), "utf8") });
      }
    }
  }
  return files;
}

describe("what the queue triggers rest on", () => {
  const sources = productSources();
  const matching = (pattern: RegExp) => sources.filter(({ text }) => pattern.test(text)).map(({ path }) => path);

  it("keeps the product from deferring or disabling foreign keys, recursing triggers or replacing rows", () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(matching(/defer_foreign_keys|PRAGMA\s+recursive_triggers|enableForeignKeyConstraints:\s*false/i)).toEqual(
      [],
    );
    expect(matching(/foreign_keys\s*=\s*(?:OFF|0|false)\b/i)).toEqual([]);
    // The one REPLACE writes a temporary table, to reset the rowid FTS would otherwise reuse.
    expect(matching(/\b(?:OR|INTO)\s+REPLACE\b|\bREPLACE\s+INTO\b/i)).toEqual(["packages/storage/src/sqlite-fts.ts"]);
    const replaced = sources.flatMap(({ text }) => [...text.matchAll(/REPLACE\s+INTO\s+([\w.]+)/gi)].map((m) => m[1]));
    expect(replaced).toEqual(["temp.work_intelligence_rowid_reset"]);
  });

  it("keeps the product from rewriting the primary key of a project data table", () => {
    const tables = PROJECT_DATA_TABLES.join("|");
    const rewrite = new RegExp(`UPDATE\\s+(?:OR\\s+\\w+\\s+)?(?:${tables})\\s+SET\\s+(?:[^;\`]*?,\\s*)?id\\s*=`, "i");
    expect(matching(rewrite)).toEqual([]);
  });
});
