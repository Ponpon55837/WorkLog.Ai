// Evidence 3: mutate one column at a time. For every column of every table that is not derived: change only that column
// of a row, insert a copy of a row that differs in that column, and delete rows. A change of a rebuilt projection
// (rebuild.mjs) that no queue row covers is a gap. Also listed: the columns a projection reads for which no mutation
// changed a result. `WITHOUT=<table,…>` runs it without those tables' entries.
import console from "node:console";
import process from "node:process";
import { CASES } from "../p20-record-refs/cases.mjs";
import { World } from "../p20-record-refs/world.mjs";
import { counterOf, queuedSince, rebuild, uncovered, withoutEntries } from "./rebuild.mjs";

const DERIVED = /^(search_|related_work_|record_changes$|projection_)/;
const TIME = "2026-03-03T03:03:03.000Z";
const ROWS_TRIED = 4;

/** The columns each rebuild reads (rebuild.mjs and the truths and loaders it calls). */
const READ = {
  projects: ["id", "name", "root_path", "status"],
  sessions: [
    "id",
    "project_id",
    "title",
    "summary",
    "work_summary_json",
    "completed_at",
    "git_branch",
    "changed_files_json",
    "changed_file_changes_json",
    "voided_at",
    "started_at",
    "walk_seq",
  ],
  work_events: ["session_id", "summary", "occurred_at"],
  raw_snapshots: ["session_id", "content", "captured_at"],
  session_links: ["id", "session_id", "related_session_id", "relation", "removed_at", "walk_seq"],
  knowledge: [
    "id",
    "project_id",
    "session_id",
    "title",
    "body",
    "tags_json",
    "references_json",
    "updated_at",
    "supersedes_id",
    "last_confirmed_session_id",
  ],
  knowledge_pages: ["id", "project_id", "sections_json"],
  report_summaries: [
    "id",
    "project_id",
    "source_session_ids_json",
    "themes_json",
    "highlights_json",
    "verification_json",
    "comparison_json",
    "risks_json",
    "decisions_json",
    "next_steps_json",
  ],
  knowledge_candidates: ["id", "project_id", "session_id"],
  knowledge_feedback: ["id", "project_id", "session_id", "kind", "reversed_at"],
  outstanding_items: ["id", "project_id", "source_session_id", "text"],
  outstanding_item_events: ["id", "project_id", "actor_session_id", "to_status", "source"],
  outstanding_cleanup_proposal_evidence: ["id", "project_id", "proposal_id", "session_id"],
};

const world = new World();
for (const step of CASES.find((entry) => entry.name === "each role once").steps) world.apply(step);
world.apply({ op: "project", project: "beta" });
world.apply({ op: "session", name: "z", project: "beta", nextSteps: ["Plain"] });
world.apply({ op: "link", from: "z", to: "a" });
const { db } = world;

const tables = db
  .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all()
  .filter(({ name }) => !DERIVED.test(name));
const infoOf = (table) => db.prepare(`PRAGMA table_info(${table})`).all();
const foreignOf = (table) => db.prepare(`PRAGMA foreign_key_list(${table})`).all();
const rowsOf = (table) =>
  db.prepare(`SELECT rowid AS _row, * FROM ${table} ORDER BY rowid DESC LIMIT ${ROWS_TRIED}`).all();
const writable = (column) => !["walk_seq", "change_seq"].includes(column.name);

function insert(table, row) {
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...Object.values(row),
  );
}

/** Rows for what the experiment world leaves empty, and the indexed Session fields it does not fill. */
function seed() {
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec(`UPDATE sessions SET git_branch = 'feature/a', started_at = '2026-09-01T00:00:00.000Z',
    changed_files_json = '["src/a.ts","src/old.ts"]',
    changed_file_changes_json = '[{"path":"src/a.ts","previousPath":"src/old.ts","status":"renamed"}]'`);
  // Paths spelled with the root and with the name, so that both change what the search paths normalize to.
  db.exec(`UPDATE sessions SET changed_files_json = json_array(
    (SELECT root_path FROM projects WHERE projects.id = sessions.project_id) || '/src/rooted.ts',
    (SELECT name FROM projects WHERE projects.id = sessions.project_id) || '/src/named.ts', 'src/a.ts', 'src/old.ts')`);
  db.exec("UPDATE knowledge SET references_json = '[\"src/a.ts\"]', tags_json = '[\"one\"]'");
  const unfilled = [];
  for (const { name: table } of tables) {
    if (rowsOf(table).length > 0 && !["raw_snapshots", "work_events"].includes(table)) continue;
    const foreign = new Map(foreignOf(table).map((key) => [key.from, key]));
    const row = {};
    for (const column of infoOf(table).filter(writable)) {
      const key = foreign.get(column.name);
      if (key) row[column.name] = db.prepare(`SELECT ${key.to} AS v FROM ${key.table} LIMIT 1`).get()?.v ?? "none";
      else if (column.name.endsWith("_at")) row[column.name] = TIME;
      else if (/^range_(from|to)$/.test(column.name)) row[column.name] = "2026-01-01";
      else if (column.name.endsWith("_json")) row[column.name] = "[]";
      else if (column.type === "INTEGER") row[column.name] = 1;
      else row[column.name] = `${table}-${column.name}`;
      if (column.name === "snoozed_until") row[column.name] = TIME;
      const allowed = enumOf(table, column.name);
      if (allowed.length > 0) row[column.name] = allowed[0];
    }
    if (table === "raw_snapshots") Object.assign(row, { kind: "handoff", content: "# Heading\nhandoff text" });
    if (table === "attention_preferences") row.state = "snoozed";
    if (table === "report_presentations") row.actor = "web";
    if (table === "report_summary_replacements") row.id = JSON.stringify([row.replaced_id, row.replaced_by_id]);
    if (table === "work_events") Object.assign(row, { id: "seed-event", summary: "seed event" });
    try {
      insert(table, row);
    } catch (error) {
      unfilled.push(`${table}: ${error.message}`);
    }
  }
  // A second handoff, so that the time of one can reorder them, and a Knowledge entry no Session ties to its project.
  insert("raw_snapshots", { ...rowsWithoutRowid("raw_snapshots"), id: "seed-handoff-2", content: "second handoff", captured_at: "2026-03-04T00:00:00.000Z" });
  const [entry] = db.prepare("SELECT * FROM knowledge LIMIT 1").all();
  delete entry.walk_seq;
  delete entry.change_seq;
  insert("knowledge", { ...entry, id: "seed-free", session_id: null, supersedes_id: null, idempotency_key: "seed-free", last_confirmed_session_id: null, references_json: "[]" });
  return unfilled;
}

function rowsWithoutRowid(table) {
  return db.prepare(`SELECT * FROM ${table} LIMIT 1`).get();
}

function enumOf(table, column) {
  const { sql } = tables.find((entry) => entry.name === table);
  const found = new RegExp(`\\b${column}\\s+IN\\s*\\(([^)]*)\\)`, "i").exec(sql);
  return found ? [...found[1].matchAll(/'([^']*)'/g)].map(([, value]) => value) : [];
}

const ids = (table) => db.prepare(`SELECT id FROM ${table} LIMIT 6`).all().map((row) => row.id);

/** Other values for a column: the other rows', its CHECK list, the referenced rows, and shapes its readers parse. */
function candidates(table, column, current) {
  const name = column.name;
  const values = [
    ...db.prepare(`SELECT DISTINCT ${name} AS v FROM ${table} LIMIT 4`).all().map((row) => row.v),
    ...enumOf(table, name),
    // SQLite lets a TEXT PRIMARY KEY hold NULL. No product code writes one, so keys are never offered it.
    ...(column.notnull || column.pk ? [] : [null]),
  ];
  const key = foreignOf(table).find((entry) => entry.from === name);
  if (key) values.push(...db.prepare(`SELECT ${key.to} AS v FROM ${key.table} LIMIT 6`).all().map((row) => row.v));
  if (name.endsWith("_id") || name === "id") values.push(...ids("sessions").slice(0, 3), ...ids("knowledge"), "fresh-id");
  if (name.endsWith("_at")) values.push(TIME, "2026-09-09T09:09:09.000Z");
  if (name.endsWith("_json")) {
    const session = ids("sessions")[2];
    values.push(
      "[]",
      '["src/other.ts"]',
      `["${session}"]`,
      `[{"sourceSessionIds":["${session}"]}]`,
      '{"nextSteps":["new #5"]}',
      '[{"path":"src/b.ts","previousPath":"src/c.ts","status":"renamed"}]',
    );
  }
  if (typeof current === "number") values.push(current + 1);
  if (typeof current === "string") values.push(`${current} mutated #777`);
  if (current === null) values.push("set #777");
  return [...new Set(values)].filter((value) => value !== current && !(column.pk && value === null));
}

const stats = { mutations: 0, refused: 0 };
const gaps = new Map();
const moved = new Set();
const refusals = new Map();

/** The projections after `write`, or null when it is refused; nothing is kept. */
function after(write) {
  db.exec("BEGIN");
  try {
    write();
    return rebuild(db);
  } catch {
    return null;
  } finally {
    db.exec("ROLLBACK");
  }
}

/** `baseline` is what the column's own effect is measured against: an inserted row changes results by itself. */
function mutate(label, column, write, baseline = null) {
  const before = rebuild(db);
  const counter = counterOf(db);
  db.exec("BEGIN");
  try {
    try {
      write();
    } catch (error) {
      stats.refused += 1;
      refusals.set(column, error.message);
      return;
    }
    stats.mutations += 1;
    const rebuilt = rebuild(db);
    const { missing } = uncovered(before, rebuilt, queuedSince(db, counter));
    if (label !== "delete" && uncovered(baseline ?? before, rebuilt, new Set()).changed.length > 0) moved.add(column);
    if (missing.length > 0) gaps.set(`${label} ${column}`, missing[0].split("\u0000")[0]);
  } finally {
    db.exec("ROLLBACK");
  }
}

/** A copy of `row` with new values in its primary key and unique columns, except the column under test. */
function copyOf(table, row, tested) {
  const unique = db
    .prepare(`PRAGMA index_list(${table})`)
    .all()
    .filter((index) => index.unique)
    .flatMap((index) => db.prepare(`PRAGMA index_info(${index.name})`).all().map((part) => part.name));
  const foreign = new Set(foreignOf(table).map((key) => key.from));
  const copy = {};
  for (const column of infoOf(table).filter(writable)) {
    const { name } = column;
    let value = row[name];
    if (name !== tested && !foreign.has(name) && (column.pk || unique.includes(name)))
      value = typeof value === "number" ? value + 1000 : `${value}-copy`;
    copy[name] = value;
  }
  return copy;
}

const unfilled = seed();
withoutEntries(db, (process.env.WITHOUT ?? "").split(",").filter(Boolean));
const empty = tables.filter(({ name }) => rowsOf(name).length === 0).map(({ name }) => name);
const columns = [];
for (const { name: table } of tables) {
  for (const column of infoOf(table)) {
    const label = `${table}.${column.name}`;
    columns.push(label);
    if (!writable(column)) continue;
    db.exec("PRAGMA foreign_keys = OFF");
    for (const row of rowsOf(table)) {
      for (const value of candidates(table, column, row[column.name])) {
        // Product code never rewrites a fact table's primary key (T10), so only the insert carries a new one.
        if (!column.pk)
          mutate("update", label, () =>
            db.prepare(`UPDATE ${table} SET ${column.name} = ? WHERE rowid = ?`).run(value, row._row),
          );
        const copy = copyOf(table, row, column.name);
        const baseline = after(() => insert(table, copyOf(table, row)));
        mutate("insert", label, () => insert(table, { ...copy, [column.name]: value }), baseline);
      }
    }
  }
  db.exec("PRAGMA foreign_keys = ON");
  for (const row of rowsOf(table))
    mutate("delete", `${table}.*`, () => db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(row._row));
}

console.log(`tables: ${tables.length}, columns: ${columns.length}, mutations applied: ${stats.mutations}, refused: ${stats.refused}`);
console.log(`tables left without a row: ${[...empty, ...unfilled].join("; ") || "none"}`);
console.log(`changed a result: ${[...moved].sort().join(", ")}`);
const silent = Object.entries(READ)
  .flatMap(([table, names]) => names.map((name) => `${table}.${name}`))
  .filter((column) => !moved.has(column));
console.log(`read by a projection, never changed a result: ${silent.join(", ") || "none"}`);
for (const column of silent) console.log(`  ${column}: last refusal: ${refusals.get(column) ?? "none"}`);
console.log(`changed a result but outside the declared read list: ${[...moved].filter((column) => !column.endsWith(".*") && !READ[column.split(".")[0]]?.includes(column.split(".")[1])).join(", ") || "none"}`);
console.log(`columns with a changed result and no covering queue row: ${gaps.size}`);
for (const [what, projection] of [...gaps].slice(0, 30)) console.log(`  GAP ${what} (${projection})`);
process.exitCode = gaps.size === 0 ? 0 : 1;
world.close();
