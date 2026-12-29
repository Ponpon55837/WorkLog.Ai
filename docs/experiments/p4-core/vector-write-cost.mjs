// 版本放成 stamp 的一種，每次寫入多幾步。產品檔不動：載入時改掉產生器的三處，再對照沒有改的。
// 先 pnpm build，再用 Node 26 跑：node docs/experiments/p4-core/vector-write-cost.mjs （幾秒）
/* global URL */
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { StatementSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NEXT = `json_set(vv, (SELECT path FROM version_author), COALESCE(json_extract(vv, (SELECT path FROM version_author)), 0) + 1)`;
const EDITS = [
  ['content_seq: { definition: "INTEGER NOT NULL DEFAULT 0", unset: "0" },', `$&\n vv: { definition: "TEXT NOT NULL DEFAULT '{}'", unset: "'{}'" },`],
  ["`${column} = ${CURRENT_REVISION_SQL}`).join", "`${column} = ${column === 'vv' ? \"(SELECT first FROM version_author)\" : CURRENT_REVISION_SQL}`).join"],
  [
    '${counted("UPDATE", ',
    `$&(stamps.includes("vv") ? [\`UPDATE \${table} SET vv = ${NEXT} WHERE rowid = NEW.rowid AND (\${contentChangedSql(columns, stamped.versioned)});\`] : []).concat(`,
  ],
  ["${contentWrite} WHERE rowid = NEW.rowid;`]\n        : [])}", "${contentWrite} WHERE rowid = NEW.rowid;`]\n        : []))}"],
];
registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith("/packages/storage/dist/schema-migrations.js")) return loaded;
    let source = String(loaded.source);
    for (const [from, to] of EDITS) {
      const loose = new RegExp(from.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(/\s+/g, "\\s*"));
      if (!loose.test(source)) throw new Error(`not found: ${from}`);
      source = source.replace(loose, (found) => to.replace("$&", () => found));
    }
    return { ...loaded, source };
  },
});
const load = (name) => import(new URL(`../../../packages/storage/dist/${name}.js`, import.meta.url).href);
const { MIGRATION_85_CHANGES, stampedTableSql } = await load("schema-migrations");
const { PROJECT_DATA_FIELDS } = await load("project-data-fields");
const { WorkIntelligenceStore } = await load("index");

const TABLES = ["sessions", "evidence", "session_links", "knowledge", "session_decisions", "knowledge_pages", "session_diagrams", "knowledge_candidates", "outstanding_items"];
const kindOf = (field) => (typeof field === "string" ? field : (field?.kind ?? "local"));
const CLASS = { content: "value", state: "presence" };

function addVectors(db) {
  db.exec(`CREATE TABLE version_author (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), author TEXT NOT NULL, path TEXT NOT NULL, first TEXT NOT NULL);
    INSERT INTO version_author VALUES (1, 'AbCdEfGhIjk', '$."AbCdEfGhIjk"', '{"AbCdEfGhIjk":1}')`);
  for (const table of TABLES) {
    const names = db.prepare(`PRAGMA table_info(${table})`).all().map(({ name }) => name);
    const previous = names.filter((name) => ["walk_seq", "change_seq", "content_seq"].includes(name));
    const classes = (of) => Object.fromEntries(names.map((name) => [name, of(name)]));
    const versioned = classes((name) => CLASS[kindOf(PROJECT_DATA_FIELDS[table][name])] ?? "none");
    // 只量步數：content_seq 的分類在這裡用同一份就夠了。
    const changes = MIGRATION_85_CHANGES[table];
    db.exec(stampedTableSql(db, { table, stamps: [...previous, "vv"], previous, versioned, content: versioned, ...(changes?.length ? { changes } : {}) }));
  }
}

let steps = 0;
for (const method of ["run", "get", "all"]) {
  const real = StatementSync.prototype[method];
  StatementSync.prototype[method] = function (...args) {
    const before = this.stat("vmStep");
    const out = real.apply(this, args);
    steps += this.stat("vmStep") - before;
    return out;
  };
}
const measured = (run) => {
  steps = 0;
  run();
  return steps;
};
const root = mkdtempSync(join(tmpdir(), "p4-core-cost-"));
const finalized = (store, key, title) =>
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title,
    summary: "A fictional summary.",
    workSummary: { outcomes: ["The valve holds."], scope: ["src"], decisions: [{ text: "Keep it dry.", origin: "agent_autonomous" }], verification: ["Checked."], nextSteps: ["Measure."] },
    changedFiles: ["src/valve.ts"],
    verification: { status: "passed" },
  }).session;

function costs(withVectors) {
  const store = new WorkIntelligenceStore(":memory:");
  if (withVectors) addVectors(store.db);
  store.updateProject(store.addProject("Fictional", root).id, { status: "tracked" });
  finalized(store, "first", "Fictional first");
  const session = finalized(store, "second", "Fictional second");
  const db = store.db;
  const decision = db.prepare("SELECT id FROM session_decisions WHERE session_id = ?").get(session.id).id;
  const item = db.prepare("SELECT id FROM outstanding_items WHERE source_session_id = ?").get(session.id).id;
  const set = (table, column, id, values) => {
    const statement = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`);
    statement.run(values[0], id);
    return measured(() => statement.run(values[1], id));
  };
  const out = {
    "Session title (one UPDATE)": set("sessions", "title", session.id, ["a", "b"]),
    "Session updated_at only": set("sessions", "updated_at", session.id, ["2030-01-01T00:00:00.000Z", "2030-01-02T00:00:00.000Z"]),
    "decision review (one UPDATE)": set("session_decisions", "review_status", decision, ["confirmed", "rejected"]),
    "item status (one UPDATE)": set("outstanding_items", "status", item, ["completed", "not_needed"]),
    "finalize a new Session": measured(() => finalized(store, "third", "Fictional third")),
    "finalize the same Session again": measured(() => finalized(store, "third", "Fictional third, again")),
  };
  const vectors = withVectors ? db.prepare("SELECT vv FROM sessions ORDER BY walk_seq").all().map(({ vv }) => vv) : [];
  store.close();
  return { out, vectors };
}
const [base, vectors] = [costs(false), costs(true)];
for (const [name, before] of Object.entries(base.out)) console.log(`${name}: ${before} -> ${vectors.out[name]} vmSteps (+${vectors.out[name] - before})`);
console.log("vectors of the three Sessions:", vectors.vectors.join(" "));
rmSync(root, { recursive: true, force: true });
