// adv-675 part 8 (ruling R7-4): `db:redact --private-blocks` covers every stored text, by the same masking E, and
// its scope is one formula over every masked row r:
//   named(r) = (P unset or π(r) = P) and (S unset or σ(r) = S) and (T unset or τ(r) < T)
// with τ(r) the completion time of σ(r) when r belongs to a Session and r's own time otherwise.
// Rows are seeded straight into every table of REDACTED_TEXT_FIELDS, the same way for all of them: each row is given
// one Session (or none), one project and one time, written into every column that could hold them, so where a row
// stands does not depend on which column the cleanup reads. Synthetic data only.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { redactDatabase, REDACTED_TEXT_FIELDS } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { insertProject } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
const LEGACY = "Legacy <private>vault phrase tango-7741</private> tail";
const EARLY = "2030-01-01T00:00:00.000Z";
const LATE = "2031-06-01T00:00:00.000Z";
const CUT = "2031-01-01T00:00:00.000Z";
const SESSION_COLUMNS = ["session_id", "source_session_id"];
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Seeded {
  table: string;
  rowid: number;
  session?: string;
  project: string;
  time: string;
}

function world() {
  const directory = makeTemporaryDirectory("adv675-p8-cleanup-");
  directories.push(directory);
  const databasePath = join(directory, "test.sqlite");
  new WorkIntelligenceStore(databasePath).close();
  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;");
  let serial = 0;
  const rows: Seeded[] = [];
  const sessionTime = new Map<string, string>();
  const insert = (
    table: string,
    place: Omit<Seeded, "table" | "rowid">,
    text: boolean,
    depth = 0,
  ): { id: string; rowid: number } => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<Any>;
    // Every row this one points at (the schema's own foreign keys) stands in the same place as it does.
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
      if (name === "id") values[name] = table === "sessions" ? place.session : id;
      else if (text && fields.has(name)) values[name] = name.endsWith("_json") ? JSON.stringify([LEGACY]) : LEGACY;
      else if (SESSION_COLUMNS.includes(name)) values[name] = place.session ?? null;
      else if (name === "project_id") values[name] = place.project;
      else if (parents.has(name)) values[name] = insert(parents.get(name)!, place, false, depth + 1).id;
      else if (name.endsWith("_at")) values[name] = place.time;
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
  for (const project of ["A", "B"]) {
    const row = { id: project, name: project, root_path: join(directory, project), status: "tracked" };
    insertProject(db, { ...row, created_at: EARLY, updated_at: EARLY });
  }
  // Four Sessions: project A or B, completed early or late. Their rows hold the text as every other table's do.
  for (const [project, time] of [
    ["A", EARLY],
    ["A", LATE],
    ["B", EARLY],
    ["B", LATE],
  ] as const) {
    const session = `s-${project}-${time.slice(0, 4)}`;
    sessionTime.set(session, time);
    rows.push({
      table: "sessions",
      session,
      project,
      time,
      rowid: insert("sessions", { session, project, time }, true).rowid,
    });
  }
  for (const table of Object.keys(REDACTED_TEXT_FIELDS)) {
    if (table === "sessions") continue;
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<Any>;
    const sessionColumn = columns.find((column) => SESSION_COLUMNS.includes(column.name));
    const throughParent = table === "outstanding_cleanup_proposals";
    for (const [project, time] of [
      ["A", EARLY],
      ["A", LATE],
      ["B", EARLY],
      ["B", LATE],
    ] as const) {
      if (sessionColumn || throughParent) {
        // A row of a Session: its own time is the other one, so only the Session's time can place it.
        const session = `s-${project}-${time.slice(0, 4)}`;
        const own = time === EARLY ? LATE : EARLY;
        rows.push({
          table,
          session,
          project,
          time: own,
          rowid: insert(table, { session, project, time: own }, true).rowid,
        });
      }
      if (!throughParent && !sessionColumn?.notnull) {
        rows.push({ table, project, time, rowid: insert(table, { project, time }, true).rowid });
      }
    }
  }
  db.close();
  const cleaned = (): Set<string> => {
    const read = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const done = new Set<string>();
      for (const row of rows) {
        const stored = read.prepare(`SELECT * FROM ${row.table} WHERE rowid = ?`).get(row.rowid) as Any;
        const fields = (REDACTED_TEXT_FIELDS as Any)[row.table] as string[];
        const hidden = fields.filter((field) => !String(stored[field]).includes("tango-7741"));
        // A row is cleaned whole or not at all.
        expect([0, fields.length], `${row.table} ${JSON.stringify(row)}`).toContain(hidden.length);
        if (hidden.length > 0) done.add(`${row.table}:${row.rowid}`);
      }
      return done;
    } finally {
      read.close();
    }
  };
  /** The formula, on the places the rows were seeded with. */
  const named = (scope: { projectId?: string; sessionId?: string; completedBefore?: string }): Set<string> =>
    new Set(
      rows
        .filter((row) => {
          const time = row.session ? sessionTime.get(row.session)! : row.time;
          return (
            (scope.projectId === undefined || row.project === scope.projectId) &&
            (scope.sessionId === undefined || row.session === scope.sessionId) &&
            (scope.completedBefore === undefined || Date.parse(time) < Date.parse(scope.completedBefore))
          );
        })
        .map((row) => `${row.table}:${row.rowid}`),
    );
  return { databasePath, rows, cleaned, named, backup: { directory: join(directory, "backups") } };
}

describe("R7-4: the cleanup covers every stored text", () => {
  it("--all hides the block in every field of every masked table, and the preview names each of them", () => {
    const w = world();
    const tables = new Set(w.rows.map((row) => row.table));
    expect([...tables].sort()).toEqual(Object.keys(REDACTED_TEXT_FIELDS).sort());
    const preview = redactDatabase({ databasePath: w.databasePath, privateBlocks: { all: true } });
    const every = Object.entries(REDACTED_TEXT_FIELDS).flatMap(([table, fields]) =>
      fields.map((field) => `${table}.${field}`),
    );
    expect([...new Set(preview.privateBlocks!.map((entry) => entry.field))].sort()).toEqual(every.sort());
    expect(JSON.stringify(preview)).not.toMatch(/tango|vault/);
    // A row of no Session is named by its own id.
    for (const entry of preview.privateBlocks!) expect(Boolean(entry.sessionId) !== Boolean(entry.recordId)).toBe(true);
    expect(w.cleaned().size).toBe(0);
    const applied = redactDatabase({
      databasePath: w.databasePath,
      apply: true,
      backup: w.backup,
      privateBlocks: { all: true },
    });
    expect(applied.privateBlocks).toEqual(preview.privateBlocks);
    expect(w.cleaned().size).toBe(w.rows.length);
    const again = redactDatabase({ databasePath: w.databasePath, privateBlocks: { all: true } });
    expect(again.privateBlocks).toEqual([]);
  });

  it("a project, a Session, a time and their combinations name the rows the formula names, in every table", () => {
    const scopes = [
      { projectId: "A" },
      { sessionId: "s-B-2030" },
      { completedBefore: CUT },
      { projectId: "B", completedBefore: CUT },
      { projectId: "A", sessionId: "s-A-2031" },
      { sessionId: "s-A-2030", completedBefore: CUT },
      { sessionId: "s-A-2031", completedBefore: CUT },
      { projectId: "B", sessionId: "s-A-2030" },
    ];
    for (const scope of scopes) {
      const w = world();
      const expected = w.named(scope);
      redactDatabase({ databasePath: w.databasePath, apply: true, backup: w.backup, privateBlocks: scope });
      expect([...w.cleaned()].sort(), JSON.stringify(scope)).toEqual([...expected].sort());
    }
    // The scopes above name rows of no Session too: a project and a time do, a Session never does.
    const w = world();
    const loose = (scope: Any) =>
      [...w.named(scope)].filter((key) => !w.rows.find((row) => `${row.table}:${row.rowid}` === key)!.session);
    expect(loose({ projectId: "A" }).length).toBeGreaterThan(10);
    expect(loose({ projectId: "B", completedBefore: CUT }).length).toBeGreaterThan(5);
    expect(loose({ sessionId: "s-B-2030" })).toEqual([]);
  });
});
