/* node run-cases.mjs [part of a name] : the smallest counterexamples and the hand-written cases of the spec. */
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkIntelligenceDatabase, redactDatabase, restoreDatabase } from "../../../packages/storage/dist/index.js";
import { clearDerived } from "../../../packages/storage/dist/projector/derived-tables.js";
import { isProjectionCurrent, resetProjection } from "../../../packages/storage/dist/projector/projector.js";
import { resetLastInsertRowid } from "../../../packages/storage/dist/sqlite-fts.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { createSearch, TABLES_SQL } from "./projection.mjs";
import { truth } from "./truth.mjs";
import { catchUpForRead } from "./read-gate.mjs";
import { createReaders, Ordered } from "./readers.mjs";
import { all, check, open, settle, slice, wire } from "./world.mjs";

const NODE26 = Number(process.versions.node.split(".")[0]) >= 26;
let serial = 0;
class Case {
  constructor({ W = 12, as, beyond, mend = true } = {}) {
    this.W = W;
    this.options = { W, as, beyond };
    this.projection = createSearch(this.options);
    wire(this.projection);
    Object.assign(this, open(undefined, { mend }));
    this.project = this.addProject("p");
  }
  addProject(name) {
    const root = join(this.directory, name);
    mkdirSync(join(root, ".openspec/handoffs"), { recursive: true });
    const { id } = this.store.addProject(name, root);
    this.store.updateProject(id, { status: "tracked" });
    return { id, name, root };
  }
  session(fields = {}, project = this.project) {
    const result = this.store.finalizeSession({
      projectRoot: project.root, idempotencyKey: `k${(serial += 1)}`, title: "Synthetic", summary: "alpha beta", changedFiles: [],
      completedAt: "2026-01-01T00:00:00.000Z", verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], verification: [], decisions: [], nextSteps: [] }, ...fields,
    });
    assert.equal(result.outcome, "finalized");
    return result.session.id;
  }
  knowledge(fields = {}, project = this.project) {
    return this.store.recordKnowledge({ projectRoot: project.root, idempotencyKey: `n${(serial += 1)}`, kind: "decision", title: "Synthetic", body: "alpha", ...fields }).knowledge.id;
  }
  handoff(content) {
    const path = `.openspec/handoffs/h${(serial += 1)}.md`;
    writeFileSync(join(this.project.root, path), content);
    const result = this.store.importHandoffs({ projectRoot: this.project.root, sourcePaths: [path] });
    assert.equal(result.outcome, "imported", JSON.stringify(result).slice(0, 300));
    return all(this.db, "SELECT session_id FROM raw_snapshots ORDER BY rowid DESC LIMIT 1")[0].session_id;
  }
  void(id) {
    this.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" });
  }
  settle() {
    settle(this.db, this.projection);
    check(this.db, { W: this.W });
  }
  readers(options = {}) {
    return createReaders(this.db, { fault: process.env.READER_FAULT, projection: this.projection, catchUp: { budgetMs: 1_000, maxEntities: 500 }, ...options });
  }
  close() {
    if (this.db.isOpen) this.store.close();
    rmSync(this.directory, { recursive: true, force: true });
  }
}
const attempt = (act) => {
  try {
    act();
    return "ok";
  } catch (error) {
    return error.code === "ERR_SQLITE_ERROR" ? error.message : (error.code ?? error.message);
  }
};
const using = (options, act) => {
  const c = new Case(options);
  try {
    return act(c);
  } finally {
    c.close();
  }
};
/** How many times `marker` stands in the bytes of the full-text shadow tables, of the other tables, and of the file. */
function traces(db, file, marker) {
  const count = (tables) => {
    let n = 0;
    for (const table of tables) {
      const statement = db.prepare(`SELECT * FROM ${table}`);
      statement.setReadBigInts(true);
      for (const row of statement.iterate())
        for (const value of Object.values(row)) {
          if (typeof value === "string" || value instanceof Uint8Array) n += Number(Buffer.from(value).includes(marker));
        }
    }
    return n;
  };
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  return {
    tables: count(["p28_search_chunks", "p28_search_paths"]),
    fts: count(["p28_search_fts_data", "p28_search_fts_idx", "p28_search_fts_docsize"]),
    today: count(["search_fts_data", "search_fts_idx", "search_chunks", "search_paths"]),
    file: readFileSync(file).includes(marker),
  };
}

const CASES = {
  "H1 a filled index cannot be reset by the framework (Node 26)": () => {
    const seen = {};
    for (const mend of [false, true])
      using({ mend }, (c) => {
        const gone = c.session();
        for (let i = 0; i < 5; i += 1) c.session();
        c.settle();
        const v2 = createSearch({ ...c.options, version: 2 });
        const upgrade = [0, 1, 2].map(() => attempt(() => slice(c.db, v2, "walk")));
        const rebuild = attempt(() => runImmediateTransaction(c.db, () => resetProjection(c.db, c.projection)));
        // A slice that failed leaves the rowid behind for the product's own writes on this connection.
        const nextWrite = attempt(() => c.void(gone));
        if (nextWrite !== "ok") {
          resetLastInsertRowid(c.db);
          c.void(gone);
        }
        // A permanent deletion meets a stored version below its own: it resets in the deletion's transaction.
        c.db.exec("UPDATE projection_state SET version = 0");
        const before = all(c.db, "SELECT COUNT(*) AS n FROM p28_search_chunks")[0].n;
        const deletion = attempt(() => c.store.deleteSession(gone));
        seen[mend ? "mended" : "as the framework is"] = { upgrade, rebuild, nextWrite, chunks: before, deletion };
        if (mend) {
          c.projection = v2;
          c.settle();
        }
      });
    const bad = NODE26 ? "ERR_OUT_OF_RANGE" : "ok";
    assert.deepEqual(seen["as the framework is"].upgrade, [bad, bad, bad]);
    assert.equal(seen["as the framework is"].rebuild, bad);
    assert.deepEqual(seen.mended.upgrade, ["ok", "ok", "ok"]);
    assert.equal(seen.mended.deletion, "ok");
    return seen;
  },
  "H1b clearDerived leaves the rowid behind for its caller (Node 26)": () =>
    using({ mend: false }, (c) => {
      for (let i = 0; i < 5; i += 1) c.session();
      c.settle();
      return attempt(() => runImmediateTransaction(c.db, () => {
        clearDerived(c.db);
        c.db.prepare("UPDATE projects SET updated_at = updated_at").run();
      }));
    }),
  "H2 two paths that differ only in a lone surrogate stop the whole index": () => {
    const files = ["x/\ud800.ts", "x/\ud801.ts"];
    const seen = {};
    for (const as of ["written", "fixed"])
      using({ as }, (c) => {
        const id = c.session({ changedFiles: files });
        c.session({ title: "Another record" });
        seen[as] = [attempt(() => slice(c.db, c.projection, "walk")), attempt(() => slice(c.db, c.projection, "walk"))];
        seen[`${as}: records found`] = c.readers().recall({ q: "alpha", limit: 5 }).hits.length;
        const today = new Ordered(c.db);
        today.rebuildIndex();
        assert.equal(today.recall({ q: "alpha", limit: 5 }).hits.length, 2, "today both are found");
        assert.ok(id);
      });
    assert.match(seen.written[0], /UNIQUE constraint/);
    assert.equal(seen["written: records found"], 0);
    assert.equal(seen["fixed: records found"], 2);
    return seen;
  },
  "L1 which of equally strong paths a hit names changes": () =>
    using({}, (c) => {
      c.session({ changedFiles: ["z/a.ts", "b/a.ts"] });
      c.settle();
      const ask = (index) => index.recall({ paths: ["a.ts"], limit: 5 }).hits[0].matchedPaths;
      const today = new Ordered(c.db, { asStored: true });
      today.rebuildIndex();
      const seen = { today: ask(today), after: ask(c.readers()) };
      assert.deepEqual(seen, { today: ["z/a.ts"], after: ["b/a.ts"] });
      return seen;
    }),
  "M2 a handoff the product takes has more than 2^12 sections": () => {
    const seen = {};
    for (const beyond of ["empty", "truncate"])
      using({ beyond }, (c) => {
        const body = Array.from({ length: 4_200 }, (_, i) => `## part ${i}\nword${i}`).join("\n");
        const id = c.handoff(`# Synthetic\n\nStatus: complete\nRecorded date: 2026-01-04\n\n## Summary\nneedle here\n\n${body}\n`);
        settle(c.db, c.projection);
        if (beyond === "truncate") check(c.db, { W: 12 });
        const today = new Ordered(c.db);
        today.rebuildIndex();
        const find = (index, q) => index.recall({ q, limit: 5 }).hits.some((hit) => hit.id === id);
        seen[beyond] = {
          characters: all(c.db, "SELECT length(content) AS n FROM raw_snapshots")[0].n,
          chunksToday: all(c.db, "SELECT COUNT(*) AS n FROM search_chunks")[0].n,
          title: [find(today, "Synthetic"), find(c.readers(), "Synthetic")],
          lastSection: [find(today, "word4199"), find(c.readers(), "word4199")],
          pending: c.readers().recall({ q: "needle", limit: 5 }).pending?.reason,
        };
      });
    assert.deepEqual(seen.empty.title, [true, false]);
    assert.deepEqual(seen.truncate.title, [true, true]);
    assert.equal(seen.truncate.pending, "skipped");
    return seen;
  },
  "limits: 2^W chunks, 2^W + 1, and no limit at all": () => {
    const seen = {};
    for (const [name, wanted, fault] of [["2^W", 8, undefined], ["2^W + 1", 9, undefined], ["no limit", 40, "no-chunk-limit"]])
      using({ W: 3 }, (c) => {
        c.projection = createSearch({ W: 3, fault });
        const ids = [c.session(), c.session(), c.session()];
        const others = truth(c.db, { W: 12 }).chunks.filter((row) => row.doc_id === ids[0]).length;
        const work = Object.fromEntries(Array.from({ length: wanted - others }, (_, i) => [`s${i}`, ["alpha"]]));
        for (const id of ids) c.db.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run(JSON.stringify(work), id);
        seen[name] = attempt(() => settle(c.db, c.projection));
        if (!fault) check(c.db, { W: 3 });
        seen[`${name}: skips`] = all(c.db, "SELECT COUNT(*) AS n FROM projection_skips")[0].n;
      });
    assert.equal(seen["2^W: skips"], 0);
    assert.equal(seen["2^W + 1: skips"], 3);
    assert.match(seen["no limit"], /UNIQUE constraint/);
    return seen;
  },
  "walk_seq: a record deleted with its project and imported again, a merge into it, and a restored backup": () =>
    using({}, (c) => {
      const id = c.session({ changedFiles: ["a.ts"] });
      c.knowledge();
      const bundle = JSON.parse(JSON.stringify(c.store.exportProjectData({ type: "project", projectId: c.project.id })));
      const seqs = () => all(c.db, "SELECT id, walk_seq AS n FROM sessions UNION ALL SELECT id, walk_seq FROM knowledge ORDER BY id");
      const take = (strategy) => c.store.importProjectData({ bundle, remap: [], strategy });
      const first = seqs();
      c.settle();
      // No slice between the two: the queue holds one row for the deletion and the import.
      c.store.deleteProject(c.project.id, c.project.name);
      take("merge");
      const second = seqs();
      assert.deepEqual(second.map((row) => row.id), first.map((row) => row.id), "the import gives the ids back");
      assert.ok(second.every((row, i) => row.n > first[i].n));
      c.settle();
      assert.ok(all(c.db, "SELECT 1 FROM p28_search_chunks WHERE id >> 12 = ?", second[0].n).length);
      take("newer-wins");
      take("merge");
      assert.deepEqual(seqs(), second, "a merge into a record keeps its number");
      const refused = attempt(() => c.db.prepare("UPDATE sessions SET walk_seq = 1 WHERE id = ?").run(id));
      if (refused === "ok") c.db.prepare("UPDATE sessions SET walk_seq = ? WHERE id = ?").run(second.find((row) => row.id === id).n, id);
      c.store.createBackup();
      const directory = c.store.backupDirectory;
      const source = join(directory, readdirSync(directory).find((name) => name.endsWith(".sqlite")) ?? readdirSync(directory).join());
      c.project = c.addProject("q");
      c.session();
      c.settle();
      const top = all(c.db, "SELECT MAX(n) AS n FROM (SELECT walk_seq AS n FROM sessions UNION ALL SELECT walk_seq FROM knowledge)")[0].n;
      c.store.close();
      restoreDatabase({ databasePath: c.file, source, upgradeAllowedAt: null, initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:") });
      Object.assign(c, open(c.directory));
      const cleared = all(c.db, "SELECT (SELECT COUNT(*) FROM projection_state) + (SELECT COUNT(*) FROM p28_search_chunks) + (SELECT COUNT(*) FROM p28_search_fts) AS n")[0].n;
      assert.equal(cleared, 0);
      c.project = c.addProject("q");
      const next = c.session();
      const after = all(c.db, "SELECT walk_seq AS n FROM sessions WHERE id = ?", next)[0].n;
      assert.ok(after > top, "a restored file gave a number again");
      c.settle();
      return { first: first.map((row) => row.n), second: second.map((row) => row.n), update: refused, top, after };
    }),
  "walk_seq: a number given twice (only by lowering the counter by hand) sticks until the old owner is applied": () =>
    using({}, (c) => {
      const old = c.session();
      c.settle();
      const { walk_seq: seq } = all(c.db, "SELECT walk_seq FROM sessions WHERE id = ?", old)[0];
      c.void(old);
      runImmediateTransaction(c.db, () => c.db.prepare("DELETE FROM sessions WHERE id = ?").run(old));
      c.db.prepare("UPDATE change_revisions SET data_revision = ?").run(seq - 1);
      const id = c.session();
      assert.equal(all(c.db, "SELECT walk_seq AS n FROM sessions WHERE id = ?", id)[0].n, seq);
      return {
        slices: [0, 1].map(() => attempt(() => slice(c.db, c.projection, "changes"))),
        current: isProjectionCurrent(c.db, c.projection),
        equal: attempt(() => check(c.db, { W: 12 })) === "ok",
        note: "the queue itself is lost with the counter: every projection fails, not this key",
      };
    }),
  "deleted text: what stays in the full-text tables and in the file": () => {
    const seen = {};
    using({}, (c) => {
      const marker = "zqsyntheticmarker";
      const id = c.session({ summary: `${marker} alpha`, title: marker });
      for (let i = 0; i < 300; i += 1) c.session({ summary: `alpha w${i} ${"text ".repeat(20)}` });
      c.settle();
      c.store.syncSearchIndex();
      seen.before = traces(c.db, c.file, marker);
      c.void(id);
      c.store.deleteSession(id);
      seen.deleted = traces(c.db, c.file, marker);
      assert.equal(seen.deleted.tables, 0);
      assert.equal(c.readers().recall({ q: marker, limit: 5 }).hits.length, 0);
      let writes = 0;
      // `today` counts the same in today's index, brought up to date by the deletion.
      while (traces(c.db, c.file, marker).fts > 0 && writes < 600) {
        for (let i = 0; i < 20; i += 1, writes += 1) c.session();
        settle(c.db, c.projection);
      }
      seen[`after ${writes} more records`] = traces(c.db, c.file, marker);
    });
    using({}, (c) => {
      const marker = "zqsyntheticmarker";
      const id = c.session({ summary: `${marker} alpha` });
      for (let i = 0; i < 300; i += 1) c.session({ summary: `alpha w${i}` });
      c.settle();
      c.void(id);
      c.store.deleteSession(id);
      c.db.exec("INSERT INTO p28_search_fts (p28_search_fts) VALUES ('optimize')");
      seen["after 'optimize'"] = traces(c.db, c.file, marker);
      seen["last_insert_rowid after 'optimize'"] = String(all(c.db, "SELECT CAST(last_insert_rowid() AS TEXT) AS n")[0].n);
      assert.equal(seen["after 'optimize'"].fts, 0);
      check(c.db, { W: 12 });
    });
    return seen;
  },
  "masked text: clearDerived empties the four places": () =>
    using({}, (c) => {
      const secret = `ghp_${"a1B2".repeat(9)}`;
      const id = c.session();
      for (let i = 0; i < 50; i += 1) c.session();
      c.db.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(`token=${secret}`, id);
      c.settle();
      // The index stores a term without the part it shares with the one before it.
      const marker = secret.toLowerCase().slice(16);
      const before = traces(c.db, c.file, marker);
      c.store.close();
      const { mode } = redactDatabase({ databasePath: c.file, apply: true, backup: { directory: join(c.directory, "backups"), keep: 1 } });
      Object.assign(c, open(c.directory));
      const after = traces(c.db, c.file, marker);
      assert.ok(before.fts > 0);
      assert.equal(after.fts + after.tables, 0);
      c.settle();
      return { mode, before, after };
    }),
  "behind: a Session voided and a file moved are not listed, and a new record is told of": () =>
    using({}, (c) => {
      const kept = c.session();
      const voided = c.session();
      const deleted = c.knowledge();
      c.settle();
      c.void(voided);
      c.db.prepare("DELETE FROM knowledge WHERE id = ?").run(deleted);
      const other = new DatabaseSync(c.file);
      other.exec("BEGIN IMMEDIATE");
      const started = performance.now();
      const answer = c.readers().recall({ q: "alpha", limit: 5 });
      const waited = performance.now() - started;
      other.exec("ROLLBACK");
      other.close();
      assert.deepEqual(answer.hits.map((hit) => hit.id), [kept]);
      assert.equal(answer.pending.reason, "behind");
      assert.ok(waited < 500, "the read waited for the lock");
      c.db.exec("BEGIN");
      const inside = attempt(() => assert.equal(catchUpForRead(c.db, [c.projection], { budgetMs: 1_000, maxEntities: 5, fault: process.env.READER_FAULT }), "in_transaction"));
      if (c.db.isTransaction) c.db.exec("ROLLBACK");
      assert.equal(inside, "ok", "an attempt inside the caller's transaction");
      return { ended: answer.ended, waitedMs: Math.round(waited) };
    }),
  "L2 two builds on one file: what fails in the older one": () =>
    using({}, (c) => {
      const id = c.session({ changedFiles: ["src/a.ts"] });
      c.knowledge({ references: ["src/a.ts"] });
      const older = c.store;
      older.recall({ q: "alpha" });
      const newer = new DatabaseSync(c.file);
      const names = newer.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_search_%'").all();
      newer.exec("BEGIN IMMEDIATE");
      for (const { name } of names) newer.exec(`DROP TRIGGER ${name}`);
      newer.exec("DROP TABLE search_dirty; DROP TABLE search_chunks; DROP TABLE search_paths; DROP TABLE search_fts;");
      newer.exec(TABLES_SQL.replaceAll("p28_", "").replaceAll("idx_search", "idx_search"));
      newer.exec("INSERT INTO schema_migrations (version, name, applied_at) SELECT MAX(version) + 1, 'x', 'x' FROM schema_migrations; COMMIT");
      newer.close();
      const { root, id: projectId } = c.project;
      const seen = {
        write: attempt(() => c.session()),
        recall: attempt(() => older.recall({ q: "alpha" })),
        knowledgeWords: attempt(() => older.searchKnowledgeForAgent({ projectId, query: "alpha beta" })),
        context: attempt(() => older.getContext(root, { task: "alpha", paths: ["src/a.ts"] })),
        contextWithoutTask: attempt(() => older.getContext(root)),
        fileHistory: attempt(() => older.getFileHistory({ projectRoot: root, paths: ["src/a.ts"] })),
        session: attempt(() => older.getSessionById(id)),
        sessions: attempt(() => older.listSessions({ projectId })),
        triggers: names.length,
      };
      assert.match(seen.recall, /no such table/);
      return seen;
    }),
  "upgrade: the first open and the first search after the switch": () =>
    using({}, (c) => {
      for (let i = 0; i < 20; i += 1) c.session();
      const first = c.readers().recall({ q: "alpha", limit: 5 });
      assert.equal(first.pending.reason, "rebuilding");
      assert.equal(first.hits.length, 0);
      slice(c.db, c.projection, "walk", 3);
      assert.equal(c.readers().recall({ q: "alpha", limit: 5 }).pending.reason, "rebuilding");
      c.settle();
      const later = c.readers().recall({ q: "alpha", limit: 5 });
      assert.equal(later.pending, undefined);
      return { first: first.pending, later: later.hits.length };
    }),
  "bad stored values: derive never stops the index": () =>
    using({}, (c) => {
      const values = ["[", "null", "7", "", '"a"', "{}", '{"a":{"b":1}}', Buffer.from([0xff, 0xfe]), '["\\u0000a.ts"]'];
      for (const value of values)
        for (const column of ["changed_files_json", "work_summary_json"]) c.db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, c.session());
      c.db.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(Buffer.from([0xff]), c.session());
      settle(c.db, c.projection);
      // The record that cannot be read names no project: an answer about any project is short of it.
      assert.equal(c.readers().recall({ q: "alpha", projectId: c.project.id, limit: 5 }).pending?.reason, "skipped");
      return all(c.db, "SELECT reason, project_id, COUNT(*) AS n FROM projection_skips GROUP BY 1, 2");
    }),
};

let failed = 0;
for (const [name, act] of Object.entries(CASES)) {
  if (process.argv[2] && !name.includes(process.argv[2])) continue;
  try {
    console.log(`ok    ${name}\n      ${JSON.stringify(act())}`);
  } catch (error) {
    failed += 1;
    console.log(`WRONG ${name}\n${String(error.stack).slice(0, 1_500)}`);
  }
}
process.exitCode = failed ? 1 : 0;
