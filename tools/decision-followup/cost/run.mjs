// `node run.mjs <built tree> <empty folder>`: the formula as one SQL statement on the product's own schema: the same answers as the
// model's reading, and the VM steps of the true totals and of one page.
import console from "node:console";
import process from "node:process";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { byWhatIsLeft } from "../model/formulas.mjs";
import { drawsOf } from "../model/random.mjs";
import { UNSAID } from "../model/records.mjs";

const [tree, folder] = process.argv.slice(2).map((path) => resolve(path));
const { WorkIntelligenceStore } = await import(pathToFileURL(join(tree, "packages/storage/dist/index.js")));
const STATES = ["done", "not_needed", "unknown", "open"];

/** The last event that gave an item its present state. */
const closing = (column) => `(SELECT ${column} FROM outstanding_item_events e
  WHERE e.item_id = i.id AND e.to_status = i.status ORDER BY e.created_at DESC, e.id DESC LIMIT 1)`;

/** The place in STATES of one thing a decision left (`l.value`, its item `i`). */
const PART = `CASE
  WHEN i.id IS NULL THEN 2
  WHEN i.status = 'pending' THEN 3
  WHEN EXISTS (SELECT 1 FROM (SELECT ${closing("e.actor_session_id")} AS id) actor
    WHERE actor.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sessions a WHERE a.id = actor.id AND a.voided_at IS NULL)) THEN 2
  WHEN i.status = 'completed' THEN 0
  WHEN ${closing("e.cleanup_proposal_id IS NOT NULL OR e.source = 'web'")} THEN 1
  ELSE 2 END`;

const LARGEST = `CASE WHEN d.left_json IS NULL THEN 2 ELSE COALESCE(
  (SELECT MAX(${PART}) FROM json_each(d.left_json, '$.items') l LEFT JOIN outstanding_items i ON i.id = l.value), 0) END`;

const FROM = `FROM session_decisions d INDEXED BY idx_session_decisions_user
  CROSS JOIN sessions s ON s.id = d.session_id
  WHERE d.project_id = ? AND d.origin = 'user_requested' AND d.retired_at IS NULL AND s.voided_at IS NULL`;
const EACH = `SELECT d.id, d.left_json, ${LARGEST} AS state ${FROM}`;
const TOTALS = `SELECT state, left_json ->> '$.rule' AS rule, COUNT(*) AS count FROM (${EACH}) GROUP BY 1, 2`;
const PAGE = `SELECT d.id, d.text, s.title, ${LARGEST} AS state ${FROM} AND ${LARGEST} = 3
  ORDER BY s.completed_at DESC, d.session_id DESC, d.position LIMIT 50`;

/** One Session saved by the product, whose rows are copied for every other. */
function templates(database) {
  const store = new WorkIntelligenceStore(database);
  const root = join(folder);
  store.updateProject(store.addProject("Cedar Shop", root).id, { status: "tracked" });
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "template",
    title: "Template",
    summary: "Template",
    workSummary: {
      outcomes: ["Template"],
      scope: [],
      decisions: [{ text: "Always give the real count", origin: "user_requested" }],
      verification: [],
      nextSteps: ["The API list still answers 100+"],
    },
    validationStatus: "passed",
  });
  store.close();
  const db = new DatabaseSync(database);
  db.exec(`ALTER TABLE session_decisions ADD COLUMN left_json TEXT;
    CREATE INDEX idx_session_decisions_user ON session_decisions(project_id, session_id) WHERE origin = 'user_requested'`);
  const first = (table) => db.prepare(`SELECT * FROM ${table} LIMIT 1`).get();
  const rows = Object.fromEntries(
    ["sessions", "session_decisions", "outstanding_items", "outstanding_item_events"].map((table) => [
      table,
      first(table),
    ]),
  );
  return { db, rows };
}

/** Columns the triggers fill. */
const BY_DATABASE = ["walk_seq", "change_seq", "content_seq", "vv"];

function writer(db, rows) {
  const kept = new Map();
  return (table, changes) => {
    const row = { ...rows[table], ...changes };
    const columns = Object.keys(row).filter((column) => !BY_DATABASE.includes(column));
    const insert = kept.get(table) ?? db.prepare(insertOf(table, columns));
    kept.set(table, insert);
    insert.run(...columns.map((column) => row[column]));
  };
}
const insertOf = (table, columns) =>
  `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;

const CLOSINGS = [
  { status: "pending" },
  { status: "completed", source: "agent" },
  { status: "completed", source: "web" },
  { status: "not_needed", source: "web" },
  { status: "not_needed", source: "agent" },
];

/** `count` Sessions of one user decision and up to three items, `said` of them with a word on what is left. */
function fill({ db, rows }, count, said) {
  const add = writer(db, rows);
  const draws = drawsOf(count);
  const at = (index) => new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString();
  db.exec("PRAGMA foreign_keys = OFF; BEGIN");
  for (let index = 0; index < count; index += 1) {
    const session = `s${index}`;
    const voided = draws.chance(0.03) ? { voided_at: at(index), void_reason: "Template" } : {};
    add("sessions", {
      id: session,
      idempotency_key: session,
      external_session_id: null,
      completed_at: at(index),
      ...voided,
    });
    const items = Array.from({ length: draws.upTo(4) }, (_, position) => `i${index}-${position}`);
    items.forEach((id, position) => {
      const { status, source } = draws.one(CLOSINGS);
      add("outstanding_items", { id, source_session_id: session, position, status });
      if (source)
        add("outstanding_item_events", {
          id: `e${id}`,
          item_id: id,
          from_status: "pending",
          to_status: status,
          source,
          actor_session_id: source === "agent" ? `s${draws.upTo(count)}` : null,
        });
    });
    const left = { items: draws.some(items, 0.6), ...(draws.chance(0.2) ? { rule: true } : {}) };
    if (draws.chance(0.1)) left.items.push(UNSAID);
    add("session_decisions", {
      id: `d${index}`,
      session_id: session,
      position: 0,
      left_json: draws.chance(said) ? JSON.stringify(left) : null,
    });
  }
  db.exec("COMMIT; ANALYZE");
}

/** The same rows as the model's computer. */
function computerOf(db) {
  const events = new Map(
    db
      .prepare("SELECT * FROM outstanding_item_events")
      .all()
      .map((event) => [event.item_id, event]),
  );
  const items = db.prepare("SELECT id, status, source_session_id FROM outstanding_items").all();
  const sessions = db.prepare("SELECT id, voided_at IS NOT NULL AS voided FROM sessions").all();
  return {
    sessions: new Map(sessions.map(({ id, voided }) => [id, { voided: voided === 1 }])),
    items: new Map(
      items.map(({ id, status }) => {
        const event = events.get(id);
        return [id, { status, actor: event?.actor_session_id, by: event?.source === "web" ? "user" : "later_session" }];
      }),
    ),
  };
}

const read = byWhatIsLeft();
const MODEL = { 做完: "done", 不需要動手: "not_needed", 分不出來: "unknown", 還開著: "open" };

function disagreements(db, project) {
  const computer = computerOf(db);
  return db
    .prepare(EACH)
    .all(project)
    .filter(({ left_json: left, state }) => {
      const decision = { left: left === null ? [UNSAID] : JSON.parse(left).items, rule: false };
      return MODEL[read(decision, computer)] !== STATES[state];
    }).length;
}

function costOf(db, sql, project) {
  const statement = db.prepare(sql);
  const started = performance.now();
  const { length } = statement.all(project);
  return { rows: length, steps: statement.stat("vmStep"), ms: Math.round(performance.now() - started) };
}

console.log(
  "| 使用者決定 | 有交代 | 與模型不同 | 總數 VM 步數 | 毫秒 | 還開著一頁 VM 步數 | 毫秒 |\n|---|---|---|---|---|---|---|",
);
let differing = 0;
for (const [count, said] of [
  [1, 1],
  [1_000, 0],
  [1_000, 1],
  [10_000, 0.5],
  [10_000, 1],
]) {
  const made = templates(join(folder, `${count}-${said}.sqlite`));
  fill(made, count, said);
  const project = made.rows.sessions.project_id;
  const wrong = disagreements(made.db, project);
  const [totals, page] = [TOTALS, PAGE].map((sql) => costOf(made.db, sql, project));
  differing += wrong;
  console.log(
    `| ${count} | ${said * 100}% | ${wrong} | ${totals.steps} | ${totals.ms} | ${page.steps}（${page.rows} 筆） | ${page.ms} |`,
  );
  made.db.close();
}
process.exit(differing ? 1 : 0);
