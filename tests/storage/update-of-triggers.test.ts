import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { DamagedWorlds } from "../helpers/damaged-cell.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";

/*
 * A trigger declared `UPDATE OF c` runs for every statement that names c, whatever it writes. A write that names a
 * column to leave it as it is must do the same as one that does not name it: `SET d = d, c = c` is `SET d = d`.
 */

interface UpdateOf {
  readonly trigger: string;
  readonly table: string;
  readonly columns: readonly string[];
}

const updateOfTriggers = (db: DatabaseSync): UpdateOf[] =>
  db
    .prepare("SELECT name, tbl_name, sql FROM sqlite_schema WHERE type = 'trigger' ORDER BY name")
    .all()
    .flatMap(({ name, tbl_name: table, sql }) => {
      const columns = /\bUPDATE\s+OF\s+([\s\S]+?)\s+ON\s/i.exec(String(sql))?.[1];
      if (!columns) return [];
      return [{ trigger: String(name), table: String(table), columns: columns.split(",").map((one) => one.trim()) }];
    });

/** They only refuse a time of another form (`stored-times.ts`). */
const STORED_TIME = /^trg_instant_/;

/** What the database holds after the statement, or the words it is refused with; it is taken back. */
function after(db: DatabaseSync, sql: string): unknown {
  db.exec("SAVEPOINT tried");
  try {
    db.exec(sql);
    return fingerprintConnection(db);
  } catch (error) {
    return (error as Error).message;
  } finally {
    db.exec("ROLLBACK TO tried; RELEASE tried");
  }
}

const untouched = { differing: [], unread: [] };

/** The columns that do more when named, and the triggers no row of the seed tries, apart from those on stored times. */
function columnsThatCount(db: DatabaseSync) {
  const differing: string[] = [];
  const unread: string[] = [];
  const triggers = updateOfTriggers(db);
  for (const table of new Set(triggers.map((trigger) => trigger.table))) {
    const own = triggers.filter((trigger) => trigger.table === table);
    const columns = new Set(own.flatMap((trigger) => trigger.columns));
    const all = db.prepare("SELECT name FROM pragma_table_info(?)").all(table);
    const other = all.map(({ name }) => String(name)).find((name) => !columns.has(name))!;
    const without = after(db, `UPDATE ${table} SET ${other} = ${other}`);
    // An append-only table refuses both, and an empty one runs no trigger.
    if (typeof without === "string" || !db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get())
      unread.push(...own.map(({ trigger }) => trigger).filter((trigger) => !STORED_TIME.test(trigger)));
    for (const column of columns) {
      const withIt = after(db, `UPDATE ${table} SET ${other} = ${other}, ${column} = ${column}`);
      if (JSON.stringify(withIt) !== JSON.stringify(without)) differing.push(`${table}.${column}`);
    }
  }
  return { differing, unread };
}

describe("a column named only to be left as it is", () => {
  let worlds: DamagedWorlds;
  beforeAll(() => {
    worlds = new DamagedWorlds();
  }, 120_000);
  afterAll(() => worlds?.close());

  const opened = () => {
    const w = worlds.open();
    const db = w.user.databaseHandle;
    db.prepare(
      `INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, revision, updated_at)
       VALUES ('preference', ?, 'outstanding', 'item', '1', 'hidden', 1, '2026-01-01T00:00:00.000Z')`,
    ).run(w.projectId);
    return db;
  };

  it("changes nothing more than a statement that does not name it, for every UPDATE OF trigger", () => {
    const db = opened();
    expect(updateOfTriggers(db).length).toBeGreaterThan(10);
    expect(columnsThatCount(db)).toEqual(untouched);
  });

  it("is noticed where a trigger runs for the name alone", () => {
    const db = opened();
    db.exec(`CREATE TRIGGER trg_named AFTER UPDATE OF tags_json ON sessions BEGIN
      DELETE FROM open_sessions WHERE session_id = NEW.id;
      DELETE FROM session_paths WHERE session_id = NEW.id;
    END`);
    expect(columnsThatCount(db)).toEqual({ ...untouched, differing: ["sessions.tags_json"] });
  });
});
