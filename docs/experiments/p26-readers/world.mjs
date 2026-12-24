/*
 * A product store on a file in memory-backed storage, the prototype's tables beside the product schema, and random
 * histories over the product's own writers with bad rows written by SQL between them. From claude/p24-session-paths
 * 6208fba3; new here: projects paused and tracked again, decisions and open items, `clean`, and `advance` in place of
 * the slices after a step.
 */
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import {
  isProjectionCurrent,
  resetProjection,
  runProjectionSlice,
} from "../../../packages/storage/dist/projector/projector.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { createSessionPaths, h3, h48, purgeSession, STATS_SQL, TABLES_SQL } from "./projection.mjs";
import { sorted, truth } from "./path-truth.mjs";

const SCRATCH = existsSync("/dev/shm") ? "/dev/shm" : tmpdir();
export const scratch = () => mkdtempSync(join(SCRATCH, "p24-"));

export function random(seed) {
  let state = (Math.imul(seed + 1, 2_654_435_761) >>> 0) % 2_147_483_647 || 1;
  return (n) => (state = Number((BigInt(state) * 48_271n) % 2_147_483_647n)) % n;
}

export const plain = (rows) => rows.map((row) => ({ ...row }));
export const all = (db, sql, ...values) => plain(db.prepare(sql).all(...values));

export function stored(db) {
  return {
    rows: sorted(all(db, "SELECT * FROM session_paths"), "session_id", "path_exact"),
    stats: sorted(all(db, "SELECT * FROM path_stats"), "project_id", "path_key"),
    skips: sorted(
      all(db, "SELECT entity_id, reason, project_id FROM projection_skips WHERE name = 'session_paths'"),
      "entity_id",
      "reason",
    ),
  };
}

export const facts = (db) =>
  all(
    db,
    `SELECT id, project_id, completed_at, walk_seq, voided_at, changed_files_json, changed_file_changes_json,
       verification_json, changed_files_confirmed FROM sessions`,
  );

/** An empty database of the product, made once a process: every migration of a new file takes longer than a history. */
let template;
function emptyDatabase() {
  if (template) return template;
  const directory = scratch();
  process.on("exit", () => rmSync(directory, { recursive: true, force: true }));
  template = join(directory, "empty.sqlite");
  const store = new WorkIntelligenceStore(template);
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  store.close();
  return template;
}

export function open(directory = scratch(), { tables = true } = {}) {
  const file = join(directory, "w.sqlite");
  if (!existsSync(file)) copyFileSync(emptyDatabase(), file);
  const store = new WorkIntelligenceStore(file, {
    backup: { directory: join(directory, "backups"), keep: 1 },
  });
  store.db.exec("PRAGMA synchronous = OFF");
  if (tables && !store.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_paths'").get())
    store.db.exec(TABLES_SQL);
  return { store, db: store.db, directory };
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

export function check(db, options) {
  const held = stored(db);
  const wanted = truth(facts(db), options);
  assert.deepStrictEqual(held, wanted);
  assert.deepStrictEqual(held.stats, sorted(all(db, STATS_SQL), "project_id", "path_key"));
}

const NAMES = [
  "a.ts", "A.ts", "src/a.ts", "SRC/a.ts", "src/b.ts", "src/lib/c.ts", "caf\u00e9.ts", "cafe\u0301.ts", "J\u030c.ts",
  "\u01f0.ts", "\u0130.ts", "\u6587/x.ts", "src/lib", "src0.ts", "a.ts:12", "p1/src/a.ts", "\uffee.ts", "\u{1f600}.ts",
];
const ODD = [
  ".//a.ts", "src\\a.ts", "src//a.ts", "././src/b.ts", "src/lib/", "/abs/a.ts", "\\\\srv\\share\\a.ts", "C:\\w\\a.ts",
  "a/\ud800.ts", "n\nl.ts", " a.ts", ".", "\ufacf.ts", "\ud84a\udc4a.ts",
];
const BAD = ["", "./", "/", "x\0y", 7, null, { path: "a.ts" }, ["a.ts"]];
const STATUSES = ["passed", "failed", "not_run", "in_progress"];
const RAW_JSON = ["null", "{}", "[", "", "7", '"a.ts"', '["a.ts",]', '["a.ts",""]', '[null,"a.ts"]', "[[]]"];
const RAW_STATUS = [null, "null", "{}", '{"status":null}', '{"status":"failed"}', '{"status":5}', "[", "", "[]"];
const PRODUCT = new Set([
  "finalize", "files", "retime", "status", "confirm", "title", "void", "restore", "delete session", "delete project",
  "import", "handoff import",
]);
const DAY = 86_400_000;
const instant = (n) => new Date(Date.UTC(2026, 0, 1) + n * DAY).toISOString();

/** One history on one database. `trace` collects the steps, so a failure can be told. */
export class History {
  constructor(seed, { K = 30, bits = 48, fault, directory } = {}) {
    this.next = random(seed);
    this.options = { K, bits };
    this.fault = fault;
    this.version = 1;
    this.open = open(directory);
    this.projects = [];
    this.serial = 0;
    this.trace = [];
    this.checks = 0;
    this.counts = {};
    this.refused = {};
    this.projection = this.make(1);
  }
  make(version) {
    const { K, bits } = this.options;
    return createSessionPaths({ K, hash: bits === 3 ? h3 : h48, fault: this.fault, version });
  }
  get db() {
    return this.open.db;
  }
  get store() {
    return this.open.store;
  }
  pick(list) {
    return list[this.next(list.length)];
  }
  must(result, ...outcomes) {
    if (outcomes.includes(result.outcome)) return result;
    // A refusal of the product is a step that writes nothing; it is counted, never hidden.
    const key = `${this.kind}:${result.outcome}`;
    this.refused[key] = (this.refused[key] ?? 0) + 1;
    return undefined;
  }
  session(where = "1") {
    const ids = all(this.db, `SELECT id FROM sessions WHERE ${where} ORDER BY id`);
    return ids.length ? this.pick(ids).id : undefined;
  }
  files() {
    const wide = this.next(12) === 0 ? 19 + this.next(16) : 0;
    return [
      ...Array.from({ length: this.next(4) }, () => this.pick(NAMES)),
      ...Array.from({ length: wide }, (_, i) => `wide/${i}.ts`),
    ];
  }
  changes(names = NAMES) {
    return Array.from({ length: this.next(3) }, () => {
      const status = this.pick(["renamed", "renamed", "modified", "added"]);
      return { path: this.pick(names), status, ...(status === "renamed" ? { previousPath: this.pick(names) } : {}) };
    });
  }
  addProject() {
    const name = `p${(this.serial += 1)}`;
    const root = join(this.open.directory, name);
    mkdirSync(join(root, ".openspec/handoffs"), { recursive: true });
    const { id } = this.store.addProject(name, root);
    this.store.updateProject(id, { status: "tracked" });
    this.projects.push({ id, name, root });
  }
  finalize(store = this.store, root = this.pick(this.projects).root) {
    return this.must(
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `k${(this.serial += 1)}`,
        title: "Synthetic",
        summary: "Synthetic.",
        changedFiles: this.files(),
        changedFileChanges: this.changes(),
        completedAt: instant(this.next(8)),
        verification: { status: this.pick(STATUSES) },
        workSummary: {
          outcomes: [], scope: [], verification: [],
          decisions: this.next(3) === 0 ? ["Synthetic decision."] : [],
          nextSteps: Array.from({ length: this.next(3) }, (_, i) => `Open ${i} of ${this.serial}`),
        },
      }),
      "finalized",
    );
  }
  metadata(id, fields) {
    if (id) this.must(this.store.updateSessionMetadata({ sessionId: id, ...fields }), "updated", "unchanged");
  }
  raw(id, column, value) {
    if (id) this.db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, id);
  }
  rawFiles() {
    const pool = [...NAMES, ...ODD, ...(this.next(3) === 0 ? BAD : [])];
    const length = this.next(8) === 0 ? 18 + this.next(16) : this.next(5);
    return Array.from({ length }, (_, i) => (i > 6 ? `w${i}.ts` : this.pick(pool)));
  }

  step() {
    const steps = [
      [18, "finalize", () => this.finalize()],
      [8, "files", () =>
        this.metadata(this.session(), {
          changedFiles: this.files(),
          changedFilesMode: this.pick(["replace", "merge"]),
          changedFileChanges: this.changes(),
        })],
      [5, "retime", () => this.metadata(this.session(), { completedAt: instant(this.next(8)) })],
      [5, "status", () => {
        const id = this.session();
        if (id) this.store.updateSessionVerification(id, { status: this.pick(STATUSES) });
      }],
      [3, "confirm", () =>
        this.metadata(this.session("changed_files_json = '[]'"), { changedFiles: [], changedFilesMode: "replace" })],
      [2, "title", () => {
        const id = this.session();
        if (id) this.store.updateSessionTitle({ sessionId: id, title: `T${this.next(99)}` });
      }],
      [7, "void", () => {
        const id = this.session("voided_at IS NULL");
        if (id) this.must(this.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" }), "session_void_updated");
      }],
      [5, "restore", () => {
        const id = this.session("voided_at IS NOT NULL");
        if (id)
          this.must(this.store.setSessionVoid({ sessionId: id, voided: false, reason: "x" }), "session_void_updated");
      }],
      [5, "delete session", () => {
        const id = this.session("voided_at IS NOT NULL");
        if (id) this.store.deleteSession(id);
      }],
      [3, "purge session", () => {
        const id = this.session();
        if (!id) return;
        runImmediateTransaction(this.db, () => {
          this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
          purgeSession(this.db, this.projection, id);
        });
        assert.equal(all(this.db, "SELECT 1 FROM session_paths WHERE session_id = ?", id).length, 0);
      }],
      [3, "clean", () => {
        // The Sessions the projection cannot read, removed as a user would: else no answer is ever complete again.
        for (const { id } of all(this.db, `SELECT s.id FROM sessions s JOIN projection_skips k ON k.entity_id = s.id`)) {
          this.raw(id, "completed_at", instant(this.next(8)));
          this.raw(id, "changed_files_json", '["a.ts"]');
          this.raw(id, "changed_file_changes_json", "[]");
          this.raw(id, "verification_json", '{"status":"passed"}');
        }
      }],
      [2, "pause", () => this.store.updateProject(this.pick(this.projects).id, { status: "paused" })],
      [4, "track", () => {
        for (const { id } of this.projects) this.store.updateProject(id, { status: "tracked" });
      }],
      [1, "delete project", () => {
        if (this.projects.length < 2) return;
        const [project] = this.projects.splice(this.next(this.projects.length), 1);
        this.store.deleteProject(project.id, project.name);
      }],
      [1, "add project", () => this.projects.length < 4 && this.addProject()],
      [1, "import", () => this.import()],
      [1, "handoff import", () => this.handoff()],
      [6, "raw files", () => this.raw(this.session(), "changed_files_json", JSON.stringify(this.rawFiles()))],
      [5, "raw changes", () => {
        const changes = this.changes([...NAMES, ...ODD, ...BAD]);
        if (this.next(4) === 0) changes.push(this.pick([null, 5, {}, { path: "a.ts", previousPath: null }]));
        if (this.next(6) === 0) for (let i = 0; i < 16; i += 1) changes.push({ path: `r${i}`, previousPath: `o${i}` });
        this.raw(this.session(), "changed_file_changes_json", JSON.stringify(changes));
      }],
      [2, "raw json", () =>
        this.raw(
          this.session(),
          this.pick(["changed_files_json", "changed_file_changes_json"]),
          this.next(6) === 0 ? Buffer.from([91, 34, 0xff, 34, 93]) : this.pick(RAW_JSON),
        )],
      [1, "raw utf-8", () =>
        this.db.exec(`UPDATE sessions SET changed_files_json = CAST(X'5B22FF61222C22FE61225D' AS TEXT)
          WHERE id = (SELECT MIN(id) FROM sessions)`)],
      [1, "raw oversized", () =>
        this.raw(this.session(), "changed_files_json", JSON.stringify(["x".repeat(this.options.K * 6_003 - 2 + this.next(2))]))],
      [2, "raw status", () => this.raw(this.session(), "verification_json", this.pick(RAW_STATUS))],
      [1, "raw instant", () => {
        const id = this.session();
        if (!id) return;
        // The product's trigger refuses it, as an older database's row was never asked.
        const { sql } = this.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'trg_instant_sessions_update'").get();
        this.db.exec("DROP TRIGGER trg_instant_sessions_update");
        this.raw(id, "completed_at", this.pick(["2026-01-01", "2026-01-01T00:00:00Z", "soon", "2026-01-02T00:00:00.000+08:00"]));
        this.db.exec(sql);
      }],
      [1, "raw move", () => {
        const id = this.session();
        if (!id) return;
        this.db.exec("PRAGMA foreign_keys = OFF");
        this.raw(id, "project_id", this.pick(this.projects).id);
        this.db.exec("PRAGMA foreign_keys = ON");
      }],
      [1, "reset", () => runImmediateTransaction(this.db, () => resetProjection(this.db, this.projection))],
      [1, "new version", () => (this.projection = this.make((this.version += 1)))],
      [1, "older build", () => {
        const older = this.make(this.version - 1);
        const before = JSON.stringify(stored(this.db));
        const newer = all(this.db, "SELECT version FROM projection_state")[0]?.version === this.version;
        if (!newer) return;
        slice(this.db, older, "changes");
        slice(this.db, older, "walk");
        assert.equal(JSON.stringify(stored(this.db)), before, "an older build wrote");
        assert.throws(() => purgeSession(this.db, older, this.session() ?? "x"));
      }],
      [2, "failed slice", () => {
        // A crash between two statements of a slice: everything of it is rolled back.
        let left = this.next(6);
        const broken = {
          ...this.projection,
          onDifference: (...given) => {
            this.projection.onDifference(...given);
            if ((left -= 1) < 0) throw new Error("crash");
          },
        };
        try {
          slice(this.db, broken, this.pick(["changes", "walk"]), 5);
        } catch (error) {
          if (error.message !== "crash") throw error;
        }
      }],
      [1, "reopen", () => {
        this.store.close();
        this.open = open(this.open.directory);
      }],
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
      // Some writers of the product throw on the bad rows written here; the write is rolled back, so it is a refusal.
      if (!PRODUCT.has(kind) || error instanceof assert.AssertionError) throw error;
      const key = `${kind}: ${String(error.message).slice(0, 60)}`;
      this.refused[key] = (this.refused[key] ?? 0) + 1;
    }
    this.advance();
  }

  advance() {
    for (let slices = this.next(4); slices > 0; slices -= 1)
      slice(this.db, this.projection, this.pick(["changes", "changes", "walk"]), 1 + this.next(6));
    if (isProjectionCurrent(this.db, this.projection)) this.verify();
  }

  verify() {
    this.checks += 1;
    check(this.db, this.options);
  }

  /** The end of a history: settled equals the truth, and a second replay of everything writes nothing. */
  finish() {
    settle(this.db, this.projection, 7);
    this.verify();
    // What is left to reclaim is not a rewrite: a reader's short slices may have left some.
    slice(this.db, this.projection, "changes");
    const before = all(this.db, "SELECT total_changes() AS n")[0].n;
    const sessions = all(this.db, "SELECT id FROM sessions");
    this.db.exec("INSERT INTO projection_walks VALUES ('session_paths', '', '', NULL)");
    slice(this.db, this.projection, "walk", sessions.length + 1);
    // The walk's own two rows are all that may be written.
    const bookkeeping = 2;
    assert.equal(all(this.db, "SELECT total_changes() AS n")[0].n - before, bookkeeping, "a replay rewrote rows");
    // A deleted Session leaves no `upsert` queue row behind: those are never reclaimed.
    assert.equal(
      all(this.db, `SELECT 1 FROM record_changes WHERE entity_type = 'session' AND op = 'upsert'
        AND entity_id NOT IN (SELECT id FROM sessions)`).length,
      0,
      "a deleted Session stayed queued as an upsert",
    );
  }

  /** Another machine's project at another path, imported with a remap; now and then the same rows again, changed. */
  import() {
    const target = this.pick(this.projects);
    const directory = scratch();
    const other = open(directory, { tables: false });
    try {
      const root = join(directory, "elsewhere");
      mkdirSync(root);
      const { id } = other.store.addProject("elsewhere", root);
      other.store.updateProject(id, { status: "tracked" });
      const made = [this.finalize(other.store, root), this.finalize(other.store, root)].filter(Boolean);
      const send = () =>
        this.store.importProjectData({
          bundle: JSON.parse(JSON.stringify(other.store.exportProjectData({ type: "project", projectId: id }))),
          remap: [{ from: root, to: target.root }],
          strategy: "newer-wins",
        });
      const first = send();
      this.imported = (this.imported ?? 0) + ((first.additions.sessions ?? 0) + (first.updates.sessions ?? 0));
      if (made.length && this.next(2)) {
        other.store.updateSessionMetadata({ sessionId: made[0].session.id, changedFiles: this.files() });
        send();
      }
    } finally {
      other.store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }
  handoff() {
    const { root } = this.pick(this.projects);
    const path = `.openspec/handoffs/h${(this.serial += 1)}.md`;
    writeFileSync(
      join(root, path),
      `# H\n\nStatus: complete\nRecorded date: 2026-01-04\n\n## Summary\nSynthetic ${this.serial}.\n\n## Changed files\n- src/a.ts\n- h.ts\n`,
    );
    this.must(this.store.importHandoffs({ projectRoot: root, sourcePaths: [path] }), "imported");
  }
  close() {
    this.store.close();
    rmSync(this.open.directory, { recursive: true, force: true });
  }
}
