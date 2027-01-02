// #675 B round 2 (advice-675-copies): C(s), the cells that can hold a copy of a Session's text, has one definition
// (REDACTED_TEXT_FIELDS × σ of ROW_SCOPE), and three readers follow it: the write that hides a block later
// (hideSessionCopies), the cleanup (`db:redact --private-blocks --session`) and export (REDACTABLE_FIELDS).
// Each claim is a set equality, with the expected set computed from where the rows were seeded or from the schema,
// never from the list under test:
//   1. cells hideSessionCopies changes = { (r, f) : r seeded under s, f masked } \ live(s)
//   2. rows it reads for s             = rows the cleanup's --session names
//   3. columns of a masked table that hold a Session id (schema) = columns σ reads ∪ NOT_AN_OWNER
//   4. export's masked columns         = the masked columns of the tables export carries
// A table or column added to the masked list is seeded here without a change to this file.
// The seeding is that of tests/storage/adv675-p8-cleanup-coverage.test.ts. Synthetic data only.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";
import {
  hideSessionCopies,
  LIST_ROW_SOURCES,
  redactDatabase,
  REDACTED_TEXT_FIELDS,
  sessionRowsCondition,
} from "../../packages/storage/src/database-redaction.js";
import { REDACTABLE_FIELDS } from "../../packages/storage/src/project-data-export.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { insertProject } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
const BLOCK = "<private>vault phrase tango-7741</private>";
const OTHER = "<private>another block kilo-2218</private>";
const TEXT = `Legacy ${BLOCK} tail ${OTHER}`;
const TIME = "2030-01-01T00:00:00.000Z";
const HIDDEN = [{ field: "title" as const, literal: BLOCK }];
const SESSION_COLUMNS = ["session_id", "source_session_id"];
const LIVE = ["title", "summary", "work_summary_json", "verification_json"];
/** Columns of a masked table that name a Session the row does not belong to, by what they hold. */
const NOT_AN_OWNER: Readonly<Record<string, string>> = {
  "knowledge.last_confirmed_session_id": "the Session that last confirmed the Knowledge, not the one it was written in",
  "knowledge_pages.checked_through_session_id": "how far the page was checked: a place in the project's history",
  "knowledge_pages.covered_through_session_id": "how far the page covers: a place in the project's history",
  "knowledge_page_versions.read_from_session_id": "where the first read of the page started: a place in the history",
  "sessions.external_session_id": "the caller's own name for its conversation, not a row of this database",
};
/** Masked tables whose rows have a position and are not the items of a list a write stored, by what they hold. */
const NOT_A_LIST: Readonly<Record<string, string>> = {
  agent_review_request_items: "the Agent's reason for each item of a review page, not a list of the Session's text",
};
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Seeded {
  table: string;
  rowid: number;
  session?: string;
}

function world() {
  const directory = makeTemporaryDirectory("copies675-coverage-");
  directories.push(directory);
  const databasePath = join(directory, "test.sqlite");
  new WorkIntelligenceStore(databasePath).close();
  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;");
  let serial = 0;
  const rows: Seeded[] = [];
  const insert = (
    table: string,
    session: string | undefined,
    text: boolean,
    depth = 0,
  ): { id: string; rowid: number } => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<Any>;
    const parents = new Map<string, string>(
      (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<Any>)
        .filter((key) => key.to === "id" && !["sessions", "projects", table].includes(key.table) && depth < 3)
        .map((key) => [key.from as string, key.table as string]),
    );
    const fields = new Set<string>((REDACTED_TEXT_FIELDS as Any)[table] ?? []);
    const id = `${table}-${(serial += 1)}`;
    const values: Record<string, unknown> = {};
    for (const column of columns) {
      const name = column.name as string;
      if (name === "id") values[name] = table === "sessions" ? session : id;
      else if (text && fields.has(name)) values[name] = name.endsWith("_json") ? JSON.stringify([TEXT]) : TEXT;
      else if (SESSION_COLUMNS.includes(name)) values[name] = session ?? null;
      else if (name === "project_id") values[name] = "A";
      else if (parents.has(name)) values[name] = insert(parents.get(name)!, session, false, depth + 1).id;
      else if (name.endsWith("_at")) values[name] = TIME;
      else if (name.endsWith("_json")) values[name] = "[]";
      else if (name.endsWith("_seq") || column.dflt_value !== null) continue;
      else if (column.notnull || column.pk)
        values[name] = /INT|REAL/i.test(column.type) ? (serial += 1) : `v-${(serial += 1)}`;
    }
    const names = Object.keys(values);
    const made = db
      .prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
      .run(...(Object.values(values) as never[]));
    return { id, rowid: Number(made.lastInsertRowid) };
  };
  const project = { id: "A", name: "A", root_path: join(directory, "A"), status: "tracked" };
  insertProject(db, { ...project, created_at: TIME, updated_at: TIME });
  for (const session of ["s-1", "s-2"]) {
    rows.push({ table: "sessions", session, rowid: insert("sessions", session, true).rowid });
  }
  for (const table of Object.keys(REDACTED_TEXT_FIELDS)) {
    if (table === "sessions") continue;
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<Any>;
    const sessionColumn = columns.find((column) => SESSION_COLUMNS.includes(column.name));
    const throughParent = table === "outstanding_cleanup_proposals";
    for (const session of ["s-1", "s-2"]) {
      if (sessionColumn || throughParent) rows.push({ table, session, rowid: insert(table, session, true).rowid });
    }
    if (!throughParent && !sessionColumn?.notnull) rows.push({ table, rowid: insert(table, undefined, true).rowid });
  }
  // The Session's own fields hold the block too, in a text of their own: a cell equal to a live one is the field's
  // own text (the third case of session-copies.test.ts), and here every other cell is a copy that differs.
  db.prepare("UPDATE sessions SET title = ?, summary = ?, work_summary_json = ?, verification_json = ?").run(
    `live ${TEXT}`,
    `live ${TEXT}`,
    JSON.stringify({ outcomes: [`live ${TEXT}`] }),
    JSON.stringify({ summary: `live ${TEXT}` }),
  );
  /** Every seeded cell that no longer holds `needle`, as `table:rowid.field`. */
  const without = (needle: string): string[] =>
    rows
      .flatMap((row) => {
        const stored = db.prepare(`SELECT * FROM ${row.table} WHERE rowid = ?`).get(row.rowid) as Any;
        return ((REDACTED_TEXT_FIELDS as Any)[row.table] as string[])
          .filter((field) => !String(stored[field]).includes(needle))
          .map((field) => `${row.table}:${row.rowid}.${field}`);
      })
      .sort();
  /** The formula, on where the rows were seeded: the masked cells of the rows of `session`, the live fields apart. */
  const copies = (session: string): string[] =>
    rows
      .filter((row) => row.session === session)
      .flatMap((row) =>
        ((REDACTED_TEXT_FIELDS as Any)[row.table] as string[])
          .filter((field) => !(row.table === "sessions" && LIVE.includes(field)))
          .map((field) => `${row.table}:${row.rowid}.${field}`),
      )
      .sort();
  return { db, databasePath, rows, without, copies, directory };
}

describe("C(s): one definition of where a Session's text is copied", () => {
  it("hiding a block of s hides it in exactly the masked cells of the rows of s, the live fields apart", () => {
    const w = world();
    // Every masked table is seeded, and every one whose rows can belong to a Session has a row of s.
    expect([...new Set(w.rows.map((row) => row.table))].sort()).toEqual(Object.keys(REDACTED_TEXT_FIELDS).sort());
    expect(w.without("tango-7741")).toEqual([]);
    const changed = hideSessionCopies(w.db, "s-1", HIDDEN);
    expect(w.without("tango-7741")).toEqual(w.copies("s-1"));
    expect(w.copies("s-1").length).toBeGreaterThan(30);
    expect(changed.cells).toBe(w.copies("s-1").length);
    // A copy authorises nothing new: the block the writer did not select is still text, everywhere.
    expect(w.without("kilo-2218")).toEqual([]);
    // Hidden once: a second pass finds nothing.
    expect(hideSessionCopies(w.db, "s-1", HIDDEN)).toEqual({ rows: 0, cells: 0 });
    w.db.close();
  });

  it("reads for s the rows the cleanup's --session names, in every masked table", () => {
    const w = world();
    const read = new Set<string>();
    for (const table of Object.keys(REDACTED_TEXT_FIELDS) as Array<keyof typeof REDACTED_TEXT_FIELDS>) {
      const columns = new Set(
        (w.db.prepare(`PRAGMA table_info(${table})`).all() as Array<Any>).map((column) => column.name as string),
      );
      const condition = sessionRowsCondition(table, columns);
      if (!condition) continue;
      for (const row of w.db.prepare(`SELECT rowid FROM ${table} WHERE ${condition}`).all("s-2") as Array<Any>) {
        read.add(`${table}:${row.rowid}`);
      }
    }
    w.db.close();
    const applied = redactDatabase({
      databasePath: w.databasePath,
      apply: true,
      backup: { directory: join(w.directory, "backups") },
      privateBlocks: { sessionId: "s-2" },
    });
    expect(applied.affectedSessions).toBe(1);
    const after = new DatabaseSync(w.databasePath, { readOnly: true });
    const cleaned = new Set<string>();
    for (const row of w.rows) {
      const stored = after.prepare(`SELECT * FROM ${row.table} WHERE rowid = ?`).get(row.rowid) as Any;
      const fields = (REDACTED_TEXT_FIELDS as Any)[row.table] as string[];
      if (fields.some((field) => !String(stored[field]).includes("tango-7741")))
        cleaned.add(`${row.table}:${row.rowid}`);
    }
    after.close();
    // Of the seeded rows (a parent row made for another holds no text to clean): read for s-2 = cleaned for s-2.
    const seeded = w.rows.map((row) => `${row.table}:${row.rowid}`);
    expect(seeded.filter((row) => read.has(row)).sort()).toEqual([...cleaned].sort());
    expect(cleaned.size).toBeGreaterThan(10);
  });

  it("σ reads every column of a masked table that holds a Session id, or the column is listed with what it holds", () => {
    const w = world();
    const holders: string[] = [];
    const read: string[] = [];
    for (const table of Object.keys(REDACTED_TEXT_FIELDS) as Array<keyof typeof REDACTED_TEXT_FIELDS>) {
      const columns = (w.db.prepare(`PRAGMA table_info(${table})`).all() as Array<Any>).map(
        (column) => column.name as string,
      );
      const foreign = (w.db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<Any>)
        .filter((key) => key.table === "sessions" && key.to === "id")
        .map((key) => key.from as string);
      // The schema's own reference to a Session, or a column named as one: a list or a count of ids is neither.
      for (const column of new Set([...foreign, ...columns.filter((name) => /(^|_)session_id$/.test(name))])) {
        holders.push(`${table}.${column}`);
      }
      const condition = sessionRowsCondition(table, new Set(columns)) ?? "";
      for (const column of columns) {
        if (new RegExp(`(^|[^\\w.])${column} (= \\?1|IS NULL)`).test(condition)) read.push(`${table}.${column}`);
      }
    }
    w.db.close();
    const own = read.filter((column) => column !== "sessions.id");
    expect([...new Set([...own, ...Object.keys(NOT_AN_OWNER)])].sort()).toEqual([...new Set(holders)].sort());
    expect(own.filter((column) => column in NOT_AN_OWNER)).toEqual([]);
    expect(read).toContain("sessions.id");
  });

  it("every masked table whose rows have a position is read row by row for the parts of a block of its section", () => {
    const w = world();
    const ordered = Object.keys(REDACTED_TEXT_FIELDS).filter((table) =>
      (w.db.prepare(`PRAGMA table_info(${table})`).all() as Array<Any>).some((column) => column.name === "position"),
    );
    expect(ordered.length).toBeGreaterThan(0);
    expect([...Object.keys(LIST_ROW_SOURCES), ...Object.keys(NOT_A_LIST)].sort()).toEqual(ordered.sort());
    for (const [table, field] of Object.entries(LIST_ROW_SOURCES)) {
      const [row] = w.rows.filter((seeded) => seeded.table === table && seeded.session === "s-1");
      const parts = ["<private>HEAD-PART", "TAIL-PART</private>"];
      w.db.prepare(`UPDATE ${table} SET text = ? WHERE rowid = ?`).run("kept HEAD? <private>HEAD-PART", row!.rowid);
      hideSessionCopies(w.db, "s-1", [{ field, literal: parts.join("\n"), parts }]);
      const stored = w.db.prepare(`SELECT text FROM ${table} WHERE rowid = ?`).get(row!.rowid) as Any;
      expect(stored.text, table).toBe("kept HEAD? [REDACTED:private_block]");
    }
    w.db.close();
  });

  it("export masks the masked columns of every table it carries: one list, cut to the tables of a bundle", () => {
    const carried = new Set<string>(PROJECT_DATA_TABLES);
    const derived = Object.fromEntries(Object.entries(REDACTED_TEXT_FIELDS).filter(([table]) => carried.has(table)));
    expect(Object.fromEntries(Object.entries(REDACTABLE_FIELDS).sort())).toEqual(
      Object.fromEntries(Object.entries(derived).sort()),
    );
  });
});
