/*
 * One stored JSON text goes bad, and one public call reads or writes the database:
 *
 *   the call answers as it did before, apart from what that one text said, and the bad text is still there after it
 *
 * The columns are the schema's own, and so are the calls: only a call that touches the column is tried on it, which
 * SQLite itself tells (`touchedBy`).
 */
import crypto from "node:crypto";
import { copyFileSync } from "node:fs";
import { constants, type DatabaseSync } from "node:sqlite";
import { decode } from "../../packages/core/src/index.js";
import { cellOf } from "../../packages/storage/src/stored-cells.js";
import { buildProjections } from "./build-projections.js";
import { DERIVED, WriteWorlds, type Call, type WriteEntry, type WriteWorld } from "./write-world.js";

/** `table.column` */
export type Column = string;

/** Columns that hold JSON under another name; `columnsHoldingJson` finds in the seeded rows any that is not here. */
export const NAMED_OTHERWISE: readonly Column[] = [
  "evidence.vv",
  "knowledge.vv",
  "knowledge_candidates.vv",
  "knowledge_pages.vv",
  "outstanding_items.vv",
  "session_decisions.vv",
  "session_diagrams.vv",
  "session_links.vv",
  "sessions.vv",
  "projection_state.owed_segments",
  "report_summary_replacements.id",
  "schema_migrations.report",
  "session_diagrams.source",
  "session_paths.stored_as",
  "sessions.request_fingerprint",
];

const TEXT_COLUMNS = `SELECT m.name AS "table", p.name AS name
  FROM sqlite_schema AS m JOIN pragma_table_info(m.name) AS p
  WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT GLOB '*_fts*'
  ORDER BY m.name, p.cid`;

const columnsOf = (db: DatabaseSync): Column[] =>
  db
    .prepare(TEXT_COLUMNS)
    .all()
    .map((row) => `${String(row.table)}.${String(row.name)}`);

/** Every column the schema names `…_json`, then those it has of the ones that hold JSON under another name. */
export function jsonColumns(db: DatabaseSync): Column[] {
  const columns = columnsOf(db);
  return [
    ...columns.filter((column) => column.endsWith("_json")),
    ...NAMED_OTHERWISE.filter((column) => columns.includes(column)),
  ];
}

export const parts = (column: Column) => column.split(".") as [table: string, name: string];

/** The columns with a stored array or object, whatever they are called. */
export function columnsHoldingJson(db: DatabaseSync): Column[] {
  return columnsOf(db).filter((column) => {
    const [table, name] = parts(column);
    const sql = `SELECT 1 FROM "${table}" WHERE typeof("${name}") = 'text' AND substr("${name}", 1, 1) IN ('[', '{')
      AND CASE WHEN json_valid("${name}") THEN json_type("${name}") IN ('array', 'object') ELSE 0 END LIMIT 1`;
    return db.prepare(sql).get() !== undefined;
  });
}

/** In every bad text that can hold one, so that it is found again wherever it was kept. */
export const MARK = "damaged-7f3a";

export const DAMAGES = ["not JSON", "null", "a text", "the other container", "members of another type"] as const;
export type Damage = (typeof DAMAGES)[number];

/** The columns that may hold no value and whose JSON `null` an import reads as that (`withoutJsonNulls` there). */
const NULL_IS_NONE: ReadonlySet<Column> = new Set([
  "agent_review_requests.completion_pages_json",
  "knowledge.convention_withdrawal_json",
  "knowledge.review_json",
  "knowledge_audit.before_json",
  "session_decisions.left_json",
  "session_verification_updates.previous_json",
  "sessions.verification_json",
  "work_events.details_json",
]);
/** A snapshot is shown part by part as it was stored, whatever type a part is of. */
const SNAPSHOTS: ReadonlySet<Column> = new Set(["knowledge_audit.before_json", "knowledge_audit.after_json"]);
/** Whether the text is no damage but a value of its own, often that there is nothing; a call then only has to stand it. */
export const isNone = (column: Column, damage: Damage) =>
  (damage === "null" && NULL_IS_NONE.has(column)) ||
  (damage === "members of another type" && SNAPSHOTS.has(column)) ||
  (damage !== "not JSON" && column === "work_events.details_json");

/** What a bad text is compared with: the same value written otherwise, so that the row was changed too, and no value. */
export type Compared = "respelled" | "empty";

/** The text in place of `text`. Nothing is `null` where an object without its parts is no value. */
export function damaged(column: Column, text: string, damage: Damage | Compared): string {
  if (damage === "respelled") return `${text} `;
  if (damage === "not JSON") return `{${MARK}`;
  if (damage === "null") return "null";
  if (damage === "a text") return JSON.stringify(MARK);
  const value = JSON.parse(text) as object;
  if (damage === "empty") {
    const none = Array.isArray(value) ? "[]" : "{}";
    return decode(cellOf(...parts(column))!, none).kind === "unreadable" ? "null" : none;
  }
  const other = { [MARK]: MARK };
  if (damage === "the other container") return JSON.stringify(Array.isArray(value) ? other : [MARK]);
  if (Array.isArray(value)) {
    const wrong = typeof value[0] === "string" ? [7, other, null] : [MARK, 7, null];
    return JSON.stringify(wrong);
  }
  const keys = Object.keys(value);
  return JSON.stringify(Object.fromEntries((keys.length > 0 ? keys : ["status"]).map((key) => [key, [7, other]])));
}

/** Valid values for the columns that no write of the seed fills; `#` is the row's own number, so no two rows say the same. */
const FILLED: ReadonlyArray<readonly [Column, object, where?: string]> = [
  ["agent_read_audit.session_ids_json", ["$first", "$second"]],
  ["agent_read_audit.knowledge_ids_json", ["$rule"]],
  [
    "agent_review_requests.completion_pages_json",
    { total: 1, items: [{ slug: "gates", title: "Gates", reasons: ["cites_reviewed_session"] }] },
  ],
  ["knowledge.tags_json", ["orchard #"]],
  ["knowledge.references_json", ["docs/gate-#.md"]],
  ["knowledge.applies_to_json", ["src/**", "gate-#/**"]],
  ["knowledge_candidates.tags_json", ["seedling #"]],
  ["knowledge_candidates.references_json", ["docs/seedling-#.md"]],
  ["knowledge_candidates.applies_to_json", ["src/**", "seedling-#/**"]],
  ["knowledge.review_json", { reason: "contradicted", sessionId: "$first", at: "2026-09-20T12:00:00.000Z" }],
  ["knowledge.convention_withdrawal_json", { at: "2026-09-20T12:00:0#.000Z", by: "user", reason: "unmarked" }],
  ["knowledge_feedback.seen_json", ["$first"]],
  ["session_decisions.left_json", { items: ["$item"], rule: true }],
  [
    "schema_migrations.report",
    { rewritten: { sessions: 1 } },
    "version = (SELECT MAX(version) FROM schema_migrations)",
  ],
  ["sessions.changed_file_changes_json", [{ path: "src/first.ts", change: "modified" }]],
];
/** A derived row, filled once the projections stand. */
const FILLED_LAST: typeof FILLED = [["session_paths.stored_as", ["src/first.ts"], "path_exact = 'src/first.ts'"]];
const IMPORT_AUDITS = `INSERT INTO project_data_import_audits VALUES
  ('i1', 'd1', '2026-09-20T10:00:00.000Z', '{"sessions":1}', '{"sessions":1}', '{"sessions":1}', '{"sessions":1}'),
  ('i2', 'd2', '2026-09-20T11:00:00.000Z', '{"sessions":1}', '{"sessions":1}', '{"sessions":1}', '{"sessions":1}')`;
const REPLACEMENT = `INSERT INTO report_summary_replacements
    (replaced_id, replaced_by_id, project_id, period, range_from, range_to, calendar_key, id)
  SELECT 'gone', id, project_id, period, range_from, range_to, calendar_key, json_array('gone', id) FROM report_summaries`;

/** Two projects, a Session and a Knowledge page deleted for good, each of which leaves its counts. */
function leaveDeletions({ store, root }: WriteWorld): void {
  for (const name of ["Felled", "Cleared"]) store.deleteProject(store.addProject(name, `${root}-${name}`).id, name);
  const saved = store.finalizeSession({ projectRoot: root, idempotencyKey: "gone", title: "Gone", summary: "Gone." });
  if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: "gone", title: "Gone", question: "Where?" });
  const page = store.saveKnowledgePage({
    projectRoot: root,
    slug: "gone",
    idempotencyKey: "gone page",
    sections: [{ heading: "All", content: "Gone.", sourceSessionIds: [saved.session.id] }],
  });
  if (page.outcome !== "knowledge_page_saved") throw new Error(page.outcome);
  store.deleteKnowledgePage(page.page.id);
  store.setSessionVoid({ sessionId: saved.session.id, voided: true, reason: "Wrong." });
  store.deleteSession(saved.session.id);
}

/** Corrections of each kind, a presentation, reads of an Agent, and two rows wherever a list may lose one. */
function enrich(w: WriteWorld): void {
  const { store, ids, root, projectId } = w;
  const db = store.databaseHandle;
  for (const sessionId of [ids.first!, ids.second!]) {
    store.updateSessionVerification(sessionId, { status: "failed" }, "web");
    store.updateSessionVerification(sessionId, { status: "passed" }, "agent");
    store.updateSessionWorkSummary(
      {
        sessionId,
        idempotencyKey: `w-${sessionId}`,
        mode: "patch",
        workSummary: { outcomes: ["Pruned."], scope: ["src"] },
      },
      "agent",
    );
    store.updateSessionTitle({ sessionId, title: `Retitled ${sessionId.slice(-2)}` }, "agent");
  }
  store.linkSessions(
    { sessionId: ids.second!, relatedSessionId: ids.first!, relation: "continues", linked: true },
    "agent",
  );
  const state = { pinned: ["highlights" as const], hidden: [], overrides: [] };
  store.updateReportPresentation({ summaryId: ids.summary!, expectedRevision: 0, state });
  store.updateReportPresentation({ summaryId: ids.summary!, expectedRevision: 1, state: { ...state, pinned: [] } });
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: "fences", title: "Fences", question: "Which stand?" });
  store.saveKnowledgePage({
    projectRoot: root,
    slug: "fences",
    idempotencyKey: "fences",
    sections: [{ heading: "All", content: "They stand.", sourceSessionIds: [ids.second!] }],
  });
  for (const tool of ["work_recall", "work_search"])
    store.recordAgentRead({ tool, agentClient: "test", projectId, result: {} });
  leaveDeletions(w);
  const named = (text: string) => text.replace(/\$(\w+)/gu, (_, name: string) => ids[name]!);
  const fill = (values: typeof FILLED) => {
    for (const [column, value, where = "1"] of values) {
      const [table, name] = parts(column);
      db.prepare(`UPDATE ${table} SET ${name} = replace(?, '#', rowid) WHERE ${where}`).run(
        named(JSON.stringify(value)),
      );
    }
  };
  fill(FILLED);
  db.exec(IMPORT_AUDITS);
  db.exec(REPLACEMENT);
  buildProjections(store);
  fill(FILLED_LAST);
  // What was proposed of a Session before it changed is refused as stale, whatever a text of it says.
  store.cancelOutstandingCleanupRequest(ids.cleanup!);
  const cleanup = store.requestOutstandingCleanup({ projectRoot: root, idempotencyKey: "cleanup again" });
  if (!("request" in cleanup)) throw new Error(cleanup.outcome);
  ids.cleanup = cleanup.request.id;
}

export interface Touch {
  readonly reads: ReadonlySet<Column>;
  readonly writes: ReadonlySet<Column>;
}

/** The columns `call` reads and writes, its triggers' and its catch-up's included. */
async function touched(db: DatabaseSync, call: () => Promise<unknown>): Promise<Touch> {
  const reads = new Set<Column>();
  const writes = new Set<Column>();
  db.setAuthorizer((action, table, column) => {
    if (action === constants.SQLITE_READ) reads.add(`${table}.${column}`);
    if (action === constants.SQLITE_UPDATE) writes.add(`${table}.${column}`);
    return constants.SQLITE_OK;
  });
  try {
    await call();
  } finally {
    db.setAuthorizer(null);
  }
  return { reads, writes };
}

/** What the cell of one row became, and where. */
export interface Hit {
  readonly rowid: number | string;
  /** The row before, and its text. */
  readonly record: Readonly<Record<string, unknown>>;
  readonly was: string;
  readonly text: string;
}

/** At least as many ids as `enrich` makes. */
const ADDED_IDS = 256;

export class DamagedWorlds {
  private readonly worlds = new WriteWorlds();

  public constructor() {
    const w = this.worlds.open({ given: enrich, input: () => ({}) });
    const path = w.store.databaseHandle.location()!;
    const { busy } = w.store.databaseHandle.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number };
    if (busy) throw new Error("The seed was not written out.");
    copyFileSync(path, `${path}.seed`);
  }

  public open(entry: WriteEntry = { input: () => ({}) }): WriteWorld {
    // The ids of the additions were given out where `open` starts to count again.
    const given = (w: WriteWorld) => {
      for (let used = 0; used < ADDED_IDS; used += 1) crypto.randomUUID();
      return entry.given?.(w);
    };
    return this.worlds.open({ ...entry, given }, { isAlone: true });
  }

  public close(): void {
    this.worlds.close();
  }

  /** What a call touches once every JSON text was stored again, so that all that is made from it is owed. */
  public async touchedBy(entry: WriteEntry, call: Call): Promise<Touch> {
    const w = this.open(entry);
    const db = w.user.databaseHandle;
    for (const column of jsonColumns(db)) {
      const [table, name] = parts(column);
      try {
        db.exec(`UPDATE ${table} SET ${name} = ${name} || ' ' WHERE ${name} IS NOT NULL`);
      } catch {
        // A CHECK keeps this text as it is.
      }
    }
    return touched(w.store.databaseHandle, () => call(w, entry));
  }
}

/** What names a row; `projection_state` is the one table with JSON that has no rowid. */
export const keyOf = (table: string) => (table === "projection_state" ? "name" : "rowid");

/**
 * Damages the cell of the first row that holds a value, or of the last, and says what it now holds: nothing where no row
 * has a value, or where the schema refuses the text.
 */
export function damageCell(
  db: DatabaseSync,
  column: Column,
  damage: Damage | Compared,
  which: "first" | "last",
): Hit | undefined {
  const [table, name] = parts(column);
  const key = keyOf(table);
  const cell = db
    .prepare(
      `SELECT ${key} AS damaged_row, * FROM ${table} WHERE ${name} IS NOT NULL
        ORDER BY ${key} ${which === "last" ? "DESC" : ""} LIMIT 1`,
    )
    .get();
  if (!cell) return undefined;
  const rowid = cell.damaged_row as Hit["rowid"];
  const was = String(cell[name]);
  const text = damaged(column, was, damage);
  try {
    db.prepare(`UPDATE ${table} SET ${name} = ? WHERE ${key} = ?`).run(text, rowid);
  } catch (error) {
    if (/CHECK constraint failed/u.test(String(error))) return undefined;
    throw error;
  }
  return { rowid, record: cell, was, text };
}

/** Whether any record holds `text`; a derived row is no place to keep it. */
export function keeps(db: DatabaseSync, text: string): boolean {
  const columns = db
    .prepare(
      `SELECT m.name AS "table", p.name AS name FROM sqlite_schema AS m JOIN pragma_table_info(m.name) AS p
        WHERE m.type = 'table' AND m.name NOT GLOB '*_fts*'`,
    )
    .all();
  return columns.some(
    ({ table, name }) =>
      !DERIVED.test(String(table)) &&
      db.prepare(`SELECT 1 FROM "${table}" WHERE instr("${name}", ?) LIMIT 1`).get(text) !== undefined,
  );
}
