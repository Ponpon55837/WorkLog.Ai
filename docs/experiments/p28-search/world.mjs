/*
 * A product store on a file in memory-backed storage with the prototype beside the product's schema, wired in as the
 * product would (`PROJECTIONS`, `DERIVED_TABLES`), and random histories over the product's own writers. After
 * claude/p24-session-paths 6208fba3.
 */
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore, redactDatabase } from "../../../packages/storage/dist/index.js";
import { DERIVED_TABLES } from "../../../packages/storage/dist/projector/derived-tables.js";
import { PROJECTIONS } from "../../../packages/storage/dist/projector/projections.js";
import { isProjectionCurrent, resetProjection, runProjectionSlice } from "../../../packages/storage/dist/projector/projector.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { resetLastInsertRowid } from "../../../packages/storage/dist/sqlite-fts.js";
import { createSearch, TABLES, TABLES_SQL } from "./projection.mjs";
import { createReaders, Ordered } from "./readers.mjs";
import { ftsState, ftsTruth, sortPaths, truth } from "./truth.mjs";

const SCRATCH = existsSync("/dev/shm") ? "/dev/shm" : tmpdir();
export const scratch = () => mkdtempSync(join(SCRATCH, "p28-"));
export const all = (db, sql, ...values) => db.prepare(sql).all(...values).map((row) => ({ ...row }));

/** Wires a projection into the product's deletions and its derived tables, in this process only. */
export function wire(projection) {
  PROJECTIONS.splice(0, PROJECTIONS.length, projection);
  for (const table of TABLES) if (!DERIVED_TABLES.includes(table)) DERIVED_TABLES.push(table);
}

/**
 * Finding H1's fix, from outside: after the framework empties the full-text table the last insert rowid is put back.
 * `resetProjection` and `clearDerived` run `db.exec("DELETE FROM <table>")`, so it is caught there.
 */
export function mendReset(db) {
  db.exec = (sql) => {
    DatabaseSync.prototype.exec.call(db, sql);
    if (sql === "DELETE FROM p28_search_fts") resetLastInsertRowid(db);
  };
}

let template;
export function open(directory = scratch(), { tables = true, mend = true } = {}) {
  const file = join(directory, "w.sqlite");
  if (!existsSync(file)) {
    if (!template) {
      const made = scratch();
      process.on("exit", () => rmSync(made, { recursive: true, force: true }));
      template = join(made, "empty.sqlite");
      const store = new WorkIntelligenceStore(template);
      store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      store.close();
    }
    copyFileSync(template, file);
  }
  const store = new WorkIntelligenceStore(file, { backup: { directory: join(directory, "backups"), keep: 1 } });
  store.db.exec("PRAGMA synchronous = OFF");
  if (tables && !store.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'p28_search_chunks'").get()) store.db.exec(TABLES_SQL);
  if (mend) mendReset(store.db);
  return { store, db: store.db, directory, file };
}

export function slice(db, projection, work, maxEntities = 500) {
  const result = runProjectionSlice(db, projection, work, { maxEntities });
  assert.equal(result.busy, false);
  return result.units;
}
export function settle(db, projection, maxEntities = 500) {
  for (let i = 0; i < 10_000 && !isProjectionCurrent(db, projection); i += 1) {
    slice(db, projection, "changes", maxEntities);
    slice(db, projection, "walk", maxEntities);
  }
  assert.ok(isProjectionCurrent(db, projection), "the projection never became current");
}

/** The three tables and the skips against the truth; the full-text state against one filled at once. */
export function check(db, options) {
  const wanted = truth(db, options);
  assert.deepStrictEqual(all(db, "SELECT * FROM p28_search_chunks ORDER BY id").map((row) => ({ ...row })), wanted.chunks.map((row) => pick(row)));
  assert.deepStrictEqual(sortPaths(all(db, "SELECT * FROM p28_search_paths")), wanted.paths);
  assert.deepStrictEqual(all(db, "SELECT entity_type, entity_id, reason, project_id FROM projection_skips WHERE name = 'search' ORDER BY 1, 2"), wanted.skips);
  assert.deepStrictEqual(ftsState(db, "p28_search_fts"), ftsTruth(wanted.chunks));
}
const pick = ({ id, doc_type, doc_id, project_id, field, heading, content, weight, doc_date, content_hash }) =>
  ({ id, doc_type, doc_id, project_id, field, heading, content, weight, doc_date, content_hash });

export function random(seed) {
  let state = (Math.imul(seed + 1, 2_654_435_761) >>> 0) % 2_147_483_647 || 1;
  return (n) => (state = Number((BigInt(state) * 48_271n) % 2_147_483_647n)) % n;
}

export const WORDS = [
  "alpha", "searchIndex", "HTTPServer", "v1.7.36", "C++", "c#", "ERR_OUT_OF_RANGE", "查詢索引", "搜尋", "修正錯誤訊息", "検索インデックス",
  "カタカナ", "エラー", "검색", "SQLITE_BUSY: database is locked", "2026-01-04", "endpoint", "路由", "測試", "migration", "readme.md", "é", "a", "的",
  "src/lib/c.ts", "node24", "ｆｕｌｌｗｉｄｔｈ", "👩‍💻", "x\u0000y",
];
export const FILES = [
  "a.ts", "A.ts", "src/a.ts", "lib/a.ts", "SRC/a.ts", "src\\b.ts", "./src/lib/c.ts", "src/lib/", "a.ts:12", "b.ts#L7", "p1/src/a.ts", "文/x.ts",
  "café.ts", "\u0130.ts", "n\nl.ts", " a.ts", ".", "x/\ud800.ts", "x/\ud801.ts", "README",
];
export const QUERIES = [
  "alpha", "search index", "HTTPServer error", "v1.7.36", "C++ c#", "ERR_OUT_OF_RANGE", "查詢索引", "搜尋 錯誤訊息", "検索インデックス", "カタカナ エラー",
  "검색", "SQLITE_BUSY database is locked", "endpoint", "測試 設定", "src/lib/c.ts", "readme.md node24", "a.ts 路由", "nothingmatches", "synthetic decision",
  "handoff 遷移 alpha", "2026-01-04",
];
const DAY = 86_400_000;
const instant = (n) => new Date(Date.UTC(2026, 0, 1) + n * DAY).toISOString();
const PRODUCT = new Set(["finalize", "metadata", "title", "summary", "void", "restore", "record knowledge", "update knowledge", "delete session", "delete project", "import", "handoff", "rename", "relocate"]);

export class History {
  constructor(seed, { W = 3, fault, readerFault } = {}) {
    this.next = random(seed);
    Object.assign(this, { W, fault, readerFault, version: 1, projects: [], serial: 0, trace: [], checks: 0, counts: {}, refused: {}, results: {} });
    this.open = open();
    this.use(this.make(1));
  }
  make(version) {
    return createSearch({ W: this.W, version, fault: this.fault });
  }
  use(projection) {
    this.projection = projection;
    wire(projection);
  }
  get db() { return this.open.db; }
  get store() { return this.open.store; }
  pick(list) { return list[this.next(list.length)]; }
  tally(name) { this.results[name] = (this.results[name] ?? 0) + 1; }
  text(max = 5) { return Array.from({ length: 1 + this.next(max) }, () => this.pick(WORDS)).join(" "); }
  list(max, make) { return Array.from({ length: this.next(max + 1) }, make); }
  files() {
    const wide = this.next(14) === 0 ? 21 : 0;
    return [...this.list(3, () => this.pick(FILES)), ...Array.from({ length: wide }, (_, i) => `wide/${i}.ts`)];
  }
  id(table, where = "1") {
    const rows = all(this.db, `SELECT id FROM ${table} WHERE ${where} ORDER BY walk_seq`);
    return rows.length ? this.pick(rows).id : undefined;
  }
  summary() {
    return { outcomes: this.list(2, () => this.text(3)), scope: this.list(1, () => this.text(2)), verification: [], decisions: this.list(2, () => `Synthetic decision ${this.pick(WORDS)}`), nextSteps: this.list(2, () => `Open ${this.pick(WORDS)} ${this.serial}`) };
  }
  addProject() {
    const name = `p${(this.serial += 1)}`;
    const root = join(this.open.directory, name);
    mkdirSync(join(root, ".openspec/handoffs"), { recursive: true });
    const { id } = this.store.addProject(name, root);
    this.store.updateProject(id, { status: "tracked" });
    this.projects.push({ id, name, root });
  }
  must(result, ...outcomes) {
    if (outcomes.includes(result.outcome)) return result;
    const key = `${this.kind}:${result.outcome}`;
    this.refused[key] = (this.refused[key] ?? 0) + 1;
  }
  finalize(store = this.store, root = this.pick(this.projects).root) {
    return this.must(store.finalizeSession({
      projectRoot: root, idempotencyKey: `k${(this.serial += 1)}`, title: this.text(3), summary: this.text(8), changedFiles: this.files(),
      completedAt: instant(this.next(8)), verification: { status: this.pick(["passed", "failed"]) }, workSummary: this.summary(),
      events: this.list(2, () => ({ type: "note", summary: this.text(3), occurredAt: instant(this.next(3)) })),
    }), "finalized");
  }
  knowledgeFields() {
    return { title: this.text(3), body: this.text(8), tags: this.list(2, () => this.pick(WORDS)), references: this.list(3, () => this.pick([...FILES, "/abs/a.ts", "abcdef1", "https://x.test/a.ts", "(a.ts, src/b.ts)"])) };
  }

  step() {
    const steps = [
      [16, "finalize", () => this.finalize()],
      [8, "metadata", () => {
        const id = this.id("sessions");
        if (id) this.must(this.store.updateSessionMetadata({ sessionId: id, ...this.pick([{ changedFiles: this.files(), changedFilesMode: "replace" }, { completedAt: instant(this.next(8)) }]) }), "updated", "unchanged");
      }],
      [3, "title", () => { const id = this.id("sessions"); if (id) this.store.updateSessionTitle({ sessionId: id, title: this.text(2) }); }],
      [5, "summary", () => {
        const id = this.id("sessions");
        if (!id) return;
        const { project_id: owner, summary } = all(this.db, "SELECT project_id, summary FROM sessions WHERE id = ?", id)[0];
        void summary;
        void owner;
        // The two product writers of a summary ask for the version they replace; the row and its triggers are the same.
        this.db.prepare("UPDATE sessions SET summary = ?, work_summary_json = ? WHERE id = ?").run(this.text(8), JSON.stringify(this.summary()), id);
      }],
      [6, "void", () => { const id = this.id("sessions", "voided_at IS NULL"); if (id) this.must(this.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" }), "session_void_updated"); }],
      [4, "restore", () => { const id = this.id("sessions", "voided_at IS NOT NULL"); if (id) this.must(this.store.setSessionVoid({ sessionId: id, voided: false, reason: "x" }), "session_void_updated"); }],
      [9, "record knowledge", () => {
        const { root, id } = this.pick(this.projects);
        const sessionId = this.next(2) ? this.id("sessions", `project_id = '${id}' AND voided_at IS NULL`) : undefined;
        this.must(this.store.recordKnowledge({ projectRoot: root, idempotencyKey: `n${(this.serial += 1)}`, kind: this.pick(["decision", "pattern", "gotcha"]), ...this.knowledgeFields(), appliesTo: this.next(3) ? [] : ["src/**"], ...(sessionId ? { sessionId } : {}) }), "knowledge_recorded");
      }],
      [6, "update knowledge", () => {
        const project = this.pick(this.projects);
        const id = this.id("knowledge", `project_id = '${project.id}'`);
        if (id) this.must(this.store.updateKnowledge({ projectRoot: project.root, knowledgeId: id, ...(this.next(3) ? this.knowledgeFields() : { status: this.pick(["active", "archived"]) }) }), "knowledge_updated");
      }],
      [5, "delete session", () => { const id = this.id("sessions", "voided_at IS NOT NULL"); if (id) { this.store.deleteSession(id); this.gone("session", id); } }],
      [1, "delete project", () => {
        if (this.projects.length < 2) return;
        const [project] = this.projects.splice(this.next(this.projects.length), 1);
        this.store.deleteProject(project.id, project.name);
        // A live Session moved by raw SQL keeps its old project's rows until its slice: only rows without a record are left over.
        const left = ["p28_search_chunks", "p28_search_paths"].map((table) => `SELECT 1 FROM ${table} AS t WHERE project_id = ?1 AND NOT EXISTS (SELECT 1 FROM sessions WHERE id = t.doc_id) AND NOT EXISTS (SELECT 1 FROM knowledge WHERE id = t.doc_id)`);
        assert.equal(all(this.db, left.join(" UNION ALL "), project.id).length, 0, "a deleted project is left in the index");
      }],
      [2, "add project", () => this.projects.length < 4 && this.addProject()],
      [2, "pause", () => this.store.updateProject(this.pick(this.projects).id, { status: this.pick(["paused", "tracked"]) })],
      [2, "track", () => this.projects.forEach(({ id }) => this.store.updateProject(id, { status: "tracked" }))],
      [2, "rename", () => { const project = this.pick(this.projects); this.store.updateProject(project.id, { name: (project.name = this.pick(["src", "lib", `n${(this.serial += 1)}`])) }); }],
      [2, "relocate", () => {
        const project = this.pick(this.projects);
        const root = join(this.open.directory, `r${(this.serial += 1)}`);
        mkdirSync(join(root, ".openspec/handoffs"), { recursive: true });
        this.store.updateProjectLocation(project.id, root, true);
        project.root = root;
      }],
      [1, "import", () => this.import()],
      [3, "handoff", () => this.handoff()],
      [1, "redact", () => this.redact()],
      [1, "raw move", () => {
        const id = this.id("sessions");
        if (!id) return;
        this.db.exec("PRAGMA foreign_keys = OFF");
        this.db.prepare("UPDATE sessions SET project_id = ? WHERE id = ?").run(this.pick(this.projects).id, id);
        this.db.exec("PRAGMA foreign_keys = ON");
      }],
      [2, "raw bad", () => {
        const id = this.id("sessions");
        if (id) this.db.prepare(`UPDATE sessions SET ${this.pick(["changed_files_json", "work_summary_json"])} = ? WHERE id = ?`).run(this.pick(["[", "null", "7", '{"x":[1,"alpha"]}', '["x/\\ud800.ts","x/\\ud801.ts"]', "[]"]), id);
      }],
      [2, "raw event", () => { const id = this.id("sessions"); if (id) this.db.prepare("UPDATE work_events SET summary = ? WHERE session_id = ?").run(this.text(2), id); }],
      [1, "reset", () => runImmediateTransaction(this.db, () => resetProjection(this.db, this.projection))],
      [1, "new version", () => this.use(this.make((this.version += 1)))],
      [1, "older build", () => {
        if (all(this.db, "SELECT version FROM projection_state")[0]?.version !== this.version || this.version === 1) return;
        const older = this.make(this.version - 1);
        const before = JSON.stringify(ftsState(this.db, "p28_search_fts"));
        slice(this.db, older, "changes");
        slice(this.db, older, "walk");
        assert.equal(JSON.stringify(ftsState(this.db, "p28_search_fts")), before, "an older build wrote");
      }],
      [3, "failed slice", () => {
        let left = this.next(6);
        const broken = { ...this.projection, onDifference: (...given) => { this.projection.onDifference(...given); if ((left -= 1) < 0) throw new Error("crash"); } };
        try {
          slice(this.db, broken, this.pick(["changes", "walk"]), 5);
        } catch (error) {
          if (error.message !== "crash") throw error;
        }
      }],
      [1, "reopen", () => { this.store.close(); this.open = open(this.open.directory); }],
    ];
    if (this.projects.length === 0) this.addProject();
    let ticket = this.next(steps.reduce((sum, [weight]) => sum + weight, 0));
    const [, kind, act] = steps.find(([weight]) => (ticket -= weight) < 0);
    this.kind = kind;
    this.trace.push(kind);
    this.counts[kind] = (this.counts[kind] ?? 0) + 1;
    try {
      act();
    } catch (error) {
      if (!PRODUCT.has(kind) || error instanceof assert.AssertionError) throw error;
      const key = `${kind}: ${String(error.message).slice(0, 70)}`;
      this.refused[key] = (this.refused[key] ?? 0) + 1;
    }
    for (let slices = this.next(3); slices > 0; slices -= 1) slice(this.db, this.projection, this.pick(["changes", "changes", "walk"]), 1 + this.next(8));
    this.read();
    if (this.trace.length % 3 === 0 && isProjectionCurrent(this.db, this.projection)) this.verify();
  }
  gone(type, id) {
    assert.equal(all(this.db, "SELECT 1 FROM p28_search_chunks WHERE doc_type = ? AND doc_id = ? UNION ALL SELECT 1 FROM p28_search_paths WHERE doc_type = ? AND doc_id = ?", type, id, type, id).length, 0, "a deleted record is left in the index");
  }
  /** walk_seq: a number has one owner for good, over both tables, and a record that stays keeps its number. */
  numbers() {
    const now = new Map(all(this.db, "SELECT 's' || id AS id, walk_seq AS n FROM sessions UNION ALL SELECT 'k' || id, walk_seq FROM knowledge").map(({ id, n }) => [id, n]));
    this.owners ??= new Map();
    for (const [id, n] of now) {
      assert.equal(this.owners.get(n) ?? id, id, "a walk_seq was given again");
      assert.equal(this.numbered?.get(id) ?? n, n, "a walk_seq changed");
      this.owners.set(n, id);
    }
    this.numbered = now;
  }
  verify() {
    this.checks += 1;
    this.numbers();
    check(this.db, { W: this.W });
  }

  /** Puts the projection in one state, asks one question, and holds the answer against that state. */
  read() {
    const { db, projection } = this;
    const kind = this.pick(["current", "current", "as it is", "as it is", "behind", "behind", "rebuilding", "newer"]);
    let leave = () => {};
    if (kind === "current" || kind === "newer") settle(db, projection, 50);
    if (kind === "newer") {
      db.exec("UPDATE projection_state SET version = version + 1");
      leave = () => db.exec("UPDATE projection_state SET version = version - 1");
    } else if (kind === "rebuilding") {
      runImmediateTransaction(db, () => resetProjection(db, projection));
      if (this.next(4)) slice(db, projection, "walk", 1 + this.next(3));
    } else if (kind === "behind") {
      if (all(db, "SELECT version FROM projection_state")[0]?.version !== projection.version) settle(db, projection, 50);
      const other = new DatabaseSync(this.open.file);
      other.exec("BEGIN IMMEDIATE");
      leave = () => { other.exec("ROLLBACK"); other.close(); };
    }
    let compare;
    try {
      compare = this.ask();
    } finally {
      leave();
    }
    compare?.();
  }
  ask() {
    const { db, projection } = this;
    const seen = [];
    const readers = createReaders(db, { projection, fault: this.readerFault, seen, catchUp: { maxEntities: 1 + this.next(6), budgetMs: this.pick([0.001, 1_000, 1_000]) } });
    const project = this.next(2) ? this.pick(this.projects).id : undefined;
    const q = this.next(4) ? this.pick(QUERIES) : this.text(3);
    const one = project ?? this.projects[0].id;
    const [name, ask, scope = project] = this.pick([
      ["recall", (index) => index.recall({ q, projectId: project, limit: 1 + this.limit })],
      ["recall", (index) => index.recall({ q: this.limit % 2 ? q : undefined, paths: ["src/a.ts", "a.ts", "src"].slice(0, 1 + (this.limit % 3)), projectId: project, limit: 1 + this.limit })],
      ["related work", (index) => index.recall({ q, projectId: project, types: ["session"], limit: 20 })],
      ["related work", (index) => index.recall({ q, projectId: project, types: ["session"], range: { timeZone: "UTC", start: instant(1), end: instant(5) }, limit: 20 })],
      ["paths of a task", (index) => (index.weighted ? index.weighted([["src/a.ts", 2], ["b.ts", 1]], one, 1 + this.limit) : { items: index.knowledgeForWeightedPaths(new Map([["src/a.ts", 2], ["b.ts", 1]]), one, 1 + this.limit) }), one],
      ["knowledge", (index) => index.rankKnowledge({ q, projectId: project, status: "active", limit: 1 + this.limit })],
    ]);
    this.limit = this.next(12);
    // Scores age by the clock: both sides are asked at one time.
    const at = Date.now();
    const act = (index) => {
      const { now } = Date;
      Date.now = () => at;
      try {
        return ask(index);
      } finally {
        Date.now = now;
      }
    };
    const state = all(db, "SELECT version, EXISTS (SELECT 1 FROM projection_walks WHERE entity_type = '') AS walk FROM projection_state WHERE name = 'search'")[0];
    const answer = act(readers);
    const readable = state !== undefined && state.version === projection.version && !state.walk;
    const reason = answer.pending?.reason;
    const wanted = !readable ? (state?.version > projection.version ? "newer_version" : "rebuilding")
      : !isProjectionCurrent(db, projection) ? "behind"
      : truth(db, { W: this.W }).skips.some((skip) => (scope ? skip.project_id === scope : this.tracked(skip.project_id))) ? "skipped" : undefined;
    assert.equal(reason, wanted, `${name}: what the answer says of the projection`);
    this.tally(`${name}: ${wanted ?? "complete"}`);
    if (!readable) {
      assert.deepEqual(seen.filter((sql) => /p28_search/u.test(sql)), [], `${name}: read the index`);
      return;
    }
    if (wanted === "behind")
      for (const { id, type = "knowledge", projectId } of answer.hits ?? answer.items) {
        const [fact] = type === "session" ? all(db, "SELECT project_id FROM sessions WHERE id = ? AND voided_at IS NULL", id) : all(db, "SELECT project_id FROM knowledge WHERE id = ?", id);
        assert.ok(fact && (projectId === undefined || fact.project_id === projectId), `${name}: lists what is voided, deleted or moved`);
      }
    return wanted === undefined ? () => this.compare(name, act, answer) : undefined;
  }
  tracked(id) {
    return all(this.db, "SELECT 1 FROM projects WHERE id = ? AND status = 'tracked'", id).length > 0;
  }
  /** A complete answer against today's index, rebuilt from the facts and answered with the new tie-break. */
  compare(name, act, { ended, ...answer }) {
    void ended;
    // A document cut in another project leaves this answer "complete", but bm25 counts every project's chunks: scores move.
    if (all(this.db, "SELECT 1 FROM projection_skips LIMIT 1").length > 0) return this.tally(`${name}: complete, scores moved by a cut document elsewhere: not compared`);
    const product = new Ordered(this.db);
    product.rebuildIndex();
    assert.deepEqual(answer, act(product), `${name}: a complete answer is not today's`);
    const stored = new Ordered(this.db, { asStored: true });
    if (JSON.stringify(act(stored)) !== JSON.stringify(answer)) this.tally(`${name}: names another of equally strong paths than today`);
    this.tally(`${name}: equal to today's`);
  }
  finish() {
    settle(this.db, this.projection, 7);
    this.verify();
    slice(this.db, this.projection, "changes");
    const before = all(this.db, "SELECT total_changes() AS n")[0].n;
    this.db.exec("INSERT INTO projection_walks VALUES ('search', '', '', NULL)");
    slice(this.db, this.projection, "walk", 10_000);
    assert.equal(all(this.db, "SELECT total_changes() AS n")[0].n - before, 2, "a replay rewrote rows");
  }
  import() {
    const target = this.pick(this.projects);
    const other = open(scratch(), { tables: false });
    try {
      const root = join(other.directory, "elsewhere");
      mkdirSync(root);
      const { id } = other.store.addProject("elsewhere", root);
      other.store.updateProject(id, { status: "tracked" });
      const made = this.finalize(other.store, root);
      const send = () => this.store.importProjectData({ bundle: JSON.parse(JSON.stringify(other.store.exportProjectData({ type: "project", projectId: id }))), remap: [{ from: root, to: target.root }], strategy: "newer-wins" });
      send();
      if (made && this.next(2)) {
        // The same Session again; one deleted here for good is left out by the import.
        const again = made.session.id;
        if (this.next(2) && all(this.db, "SELECT 1 FROM sessions WHERE id = ?", again).length) {
          this.store.setSessionVoid({ sessionId: again, voided: true, reason: "x" });
          this.store.deleteSession(again);
          this.gone("session", again);
          this.tally(all(this.db, "SELECT 1 FROM session_deletion_audit WHERE session_id = ?", again).length ? "imported after deletion" : "import");
        } else other.store.updateSessionMetadata({ sessionId: again, changedFiles: this.files() });
        send();
      }
    } finally {
      other.store.close();
      rmSync(other.directory, { recursive: true, force: true });
    }
  }
  handoff() {
    const { root } = this.pick(this.projects);
    const path = `.openspec/handoffs/h${(this.serial += 1)}.md`;
    const parts = Array.from({ length: this.next(12) }, (_, i) => `## Part ${this.next(3) ? i : "same"}\n${this.next(3) ? this.text(6) : "alpha handoff copy"}\n`).join("\n");
    writeFileSync(join(root, path), `# H\n\nStatus: complete\nRecorded date: 2026-01-04\n\n## Summary\n${this.text(4)}\n\n## Changed files\n- src/a.ts\n\n${parts}`);
    this.must(this.store.importHandoffs({ projectRoot: root, sourcePaths: [path] }), "imported");
  }
  redact() {
    const id = this.id("sessions");
    if (id) this.db.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(`alpha token=ghp_${"a1B2".repeat(9)}`, id);
    this.store.close();
    try {
      const { mode } = redactDatabase({ databasePath: this.open.file, apply: true, backup: { directory: join(this.open.directory, "backups"), keep: 1 } });
      this.tally(`redaction ${mode}`);
    } finally {
      this.open = open(this.open.directory);
    }
    assert.equal(all(this.db, "SELECT 1 FROM projection_state").length, 0);
    assert.equal(all(this.db, "SELECT 1 FROM p28_search_chunks").length, 0);
  }
  close() {
    this.store.close();
    rmSync(this.open.directory, { recursive: true, force: true });
  }
}
