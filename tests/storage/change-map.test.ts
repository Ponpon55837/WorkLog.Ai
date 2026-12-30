import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";
import { CHANGE_MAP, NO_CHANGES, type ChangeEntry } from "../../packages/storage/src/change-map.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { DATABASE_SCHEMA } from "../../packages/storage/src/database-schema.js";
import { changeTriggersSql } from "../../packages/storage/src/schema-migrations.js";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import { applyMigrationsThrough } from "../helpers/schema-migration-fixture.js";

/** The entity type each table owns; an entry naming the table's primary key is the owner of exactly these. */
const OWNING_TABLE: Readonly<Record<string, string>> = {
  session: "sessions",
  knowledge: "knowledge",
  knowledge_page: "knowledge_pages",
  page_project: "projects",
};

/** The types that are an input of others, not a record: no table owns them. */
const INPUT_TYPES = ["project_path_inputs", "page_inputs", "page_source"];

/** The table whose row an input entry on a foreign key names. */
const NAMED_BY_INPUT: Readonly<Record<string, string>> = { page_inputs: "projects", page_source: "sessions" };

/** Where a column that holds another table's ID points, when the schema declares no foreign key on it. */
const REFERENCES: Readonly<Record<string, string>> = {
  "work_events.session_id": "sessions",
};

/** The pointers of the frozen map of migration 76, whose rows go before the Session they name does. */
const POINTERS_OF_76 = ["work_events.session_id", "raw_snapshots.session_id"];

/** SHA-256 of the `trg_queue_*` names and text a database migrated through each version holds. */
const QUEUE_TRIGGERS_AT: Readonly<Record<number, string>> = {
  76: "eedbed35b7ffba43ee0dfac0456b754503403e3a51051e3c91cf81b1dfa41364",
};

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  initializeWorkIntelligenceDatabase(db, ":memory:");
  return db;
}

function queueTriggers(db: DatabaseSync): Array<{ name: string; sql: string }> {
  return db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_queue_%' ORDER BY name")
    .all() as Array<{ name: string; sql: string }>;
}

const columnsOf = (db: DatabaseSync, table: string) =>
  db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; pk: number }>;

const entries = Object.entries(CHANGE_MAP) as Array<[string, readonly ChangeEntry[]]>;

describe("the change map", () => {
  const db = database();

  it("names every project data table, and gives each table with no entry a reason", () => {
    expect(Object.keys(CHANGE_MAP).sort()).toEqual([...PROJECT_DATA_TABLES].sort());
    const empty = entries.filter(([, list]) => list.length === 0).map(([table]) => table);
    expect(Object.keys(NO_CHANGES).sort()).toEqual(empty.sort());
    expect(Object.values(NO_CHANGES).filter((reason) => !reason || reason.length < 20)).toEqual([]);
  });

  it("names primary keys or keys of the owning table, existing columns, and one owner for each record type", () => {
    const owners: Record<string, string[]> = {};
    for (const [table, list] of entries) {
      const info = columnsOf(db, table);
      const primaryKey = info.find((column) => column.pk)!.name;
      const foreign = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ from: string; table: string }>;
      for (const entry of list) {
        expect({ table, missing: (entry.columns ?? []).filter((c) => !info.some((i) => i.name === c)) }).toEqual({
          table,
          missing: [],
        });
        const owns = entry.id === primaryKey && !INPUT_TYPES.includes(entry.type);
        if (entry.id === primaryKey) {
          if (owns) (owners[entry.type] ??= []).push(table);
          continue;
        }
        const { type } = entry;
        const judged = POINTERS_OF_76.includes(`${table}.${entry.id}`) || INPUT_TYPES.includes(type);
        expect({ table, type, of: entry.of }).toEqual({ table, type, of: judged ? undefined : OWNING_TABLE[type] });
        const target = foreign.find((key) => key.from === entry.id)?.table ?? REFERENCES[`${table}.${entry.id}`];
        expect({ table, column: entry.id, target }).toEqual({
          table,
          column: entry.id,
          target: OWNING_TABLE[entry.type] ?? NAMED_BY_INPUT[entry.type],
        });
      }
    }
    expect(owners).toEqual(Object.fromEntries(Object.entries(OWNING_TABLE).map(([type, table]) => [type, [table]])));
    const types = new Set(entries.flatMap(([, list]) => list.map((entry) => entry.type)));
    expect([...types].sort()).toEqual([...Object.keys(OWNING_TABLE), ...INPUT_TYPES].sort());
    // An input type is a group of columns of the row it names, or has a condition on which rows count.
    for (const [, list] of entries) {
      for (const entry of list.filter((each) => INPUT_TYPES.includes(each.type))) {
        expect((entry.columns?.length ?? 0) > 0 || entry.when !== undefined).toBe(true);
      }
    }
  });

  it("queues only what a projection reads", () => {
    const queued = new Set(entries.flatMap(([, list]) => list.map((entry) => entry.type)));
    const read = new Set(PROJECTIONS.flatMap(({ entityTypes }) => entityTypes));
    expect([...queued].sort()).toEqual([...read].sort());
  });

  it("names no entity by the empty type, which is the walk over all owners of a projection", () => {
    expect(Object.values(CHANGE_MAP).flatMap((list) => list.map((change) => change.type))).not.toContain("");
  });

  it("is what the queue triggers of a new database were made from", () => {
    const made = queueTriggers(db);
    const again = new DatabaseSync(":memory:");
    initializeWorkIntelligenceDatabase(again, ":memory:");
    again.exec(changeTriggersSql(again, CHANGE_MAP));
    expect(made.length).toBe(entries.filter(([, list]) => list.length > 0).length * 3);
    expect(queueTriggers(again)).toEqual(made);
  });

  it("keeps the queue triggers each migration made, name and text", () => {
    for (const [version, digest] of Object.entries(QUEUE_TRIGGERS_AT)) {
      const old = new DatabaseSync(":memory:");
      old.exec(DATABASE_SCHEMA);
      old.exec(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
      );
      applyMigrationsThrough(old, Number(version));
      const text = queueTriggers(old)
        .map(({ name, sql }) => `${name}\n${sql}\n`)
        .join("");
      expect({ version, digest: createHash("sha256").update(text).digest("hex") }).toEqual({ version, digest });
    }
  });

  it("leaves the four queue tables and the queue triggers to the migration, not the base schema", () => {
    const base = new DatabaseSync(":memory:");
    base.exec(DATABASE_SCHEMA);
    expect(
      base
        .prepare(
          "SELECT name FROM sqlite_master WHERE name LIKE 'trg_queue_%' OR name LIKE 'projection_%' OR name LIKE '%record_changes%'",
        )
        .all(),
    ).toEqual([]);
  });
});
