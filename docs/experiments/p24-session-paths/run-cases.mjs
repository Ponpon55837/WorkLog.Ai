/* node run-cases.mjs : the hand cases the spec asks for, then the counterexamples of the review (F1 ...). */
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { isProjectionCurrent, resetProjection } from "../../../packages/storage/dist/projector/projector.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { createSessionPaths, purgeSession } from "./projection.mjs";
import { all, check, History, settle, stored } from "./world.mjs";

const T1 = "2026-01-01T00:00:00.000Z";
const T2 = "2026-01-02T00:00:00.000Z";
const T3 = "2026-01-03T00:00:00.000Z";
const names = (n, prefix = "f") => Array.from({ length: n }, (_, i) => `${prefix}${i}.ts`);

/** A small world: `add`, `edit`, `raw`, `settle` (which compares with the truth), and a count of row writes. */
async function world(act, { K = 30, fault } = {}) {
  const history = new History(1, { K, fault });
  const { store, db } = history;
  history.addProject();
  history.addProject();
  db.exec(`CREATE TEMP TABLE writes (name TEXT)`);
  for (const table of ["session_paths", "path_stats"])
    for (const op of ["INSERT", "UPDATE", "DELETE"])
      db.exec(`CREATE TEMP TRIGGER w_${table}_${op} AFTER ${op} ON main.${table} BEGIN
        INSERT INTO writes VALUES ('${table}'); END`);
  let serial = 0;
  const w = {
    db, store, history,
    projects: history.projects,
    add: (files, { status = "passed", at = T1, changes = [], project = 0 } = {}) =>
      store.finalizeSession({
        projectRoot: history.projects[project].root, idempotencyKey: `c${(serial += 1)}`, title: "t", summary: "s",
        changedFiles: files, changedFileChanges: changes, completedAt: at, verification: { status },
      }).session.id,
    edit: (sessionId, fields) =>
      assert.equal(store.updateSessionMetadata({ sessionId, ...fields }).outcome, "updated"),
    void: (sessionId, voided = true) => store.setSessionVoid({ sessionId, voided, reason: "x" }),
    raw: (id, column, value) => history.raw(id, column, value),
    settle: () => {
      settle(db, history.projection);
      check(db, history.options);
      return stored(db);
    },
    writes: (change) => {
      db.exec("DELETE FROM writes");
      change();
      w.settle();
      const n = (name) => all(db, "SELECT COUNT(*) AS n FROM writes WHERE name = ?", name)[0].n;
      return { session_paths: n("session_paths"), path_stats: n("path_stats") };
    },
  };
  try {
    return await act(w);
  } finally {
    history.close();
  }
}

const CASES = {
  "5 files, 60, 5 again: path_stats as before": () =>
    world(
      (w) => {
        const id = w.add(names(5));
        w.add(names(2), { status: "failed", at: T2 });
        const before = w.settle().stats;
        w.edit(id, { changedFiles: names(60), changedFilesMode: "replace" });
        assert.equal(w.settle().stats.length, 2);
        w.edit(id, { changedFiles: names(5), changedFilesMode: "replace" });
        assert.deepEqual(w.settle().stats, before);
      },
      { K: 100 },
    ),
  "two newest at one instant, one deleted, then the other": () =>
    world((w) => {
      const [a, b] = [w.add(["x.ts"], { at: T3 }), w.add(["x.ts"], { at: T3 })];
      w.add(["x.ts"], { at: T1 });
      const last = () => new Date(w.settle().stats[0].last_changed_at).toISOString();
      assert.equal(last(), T3);
      for (const [id, wanted] of [[a, T3], [b, T1]]) {
        w.void(id);
        w.store.deleteSession(id);
        assert.equal(last(), wanted);
      }
    }),
  "a rename only in the change list: the old name has a row, no count": () =>
    world((w) => {
      const id = w.add([], { changes: [{ path: "new.ts", status: "renamed", previousPath: "old.ts" }] });
      w.edit(id, { changedFiles: ["new.ts"], changedFilesMode: "replace" });
      const { rows, stats } = w.settle();
      assert.deepEqual(rows.map((r) => [r.path_exact, r.role, r.rename_from_path]), [
        ["new.ts", "changed", "old.ts"],
        ["old.ts", "rename", null],
      ]);
      assert.deepEqual(stats.map((s) => s.path_key), ["new.ts"]);
    }),
  "finalize puts the old name in changed_files_json: it counts, as in today's hotspots": () =>
    world((w) => {
      w.add([], { changes: [{ path: "new.ts", status: "renamed", previousPath: "old.ts" }] });
      assert.deepEqual(w.settle().stats.map((s) => s.path_key), ["new.ts", "old.ts"]);
    }),
  "two spellings in one Session: two rows, one head, one count": () =>
    world((w) => {
      w.add(["A.ts", "a.ts"]);
      const { rows, stats } = w.settle();
      assert.deepEqual(rows.map((r) => r.key_head), [1, 0]);
      assert.equal(stats[0].session_count, 1);
    }),
  "K and K + 1, the change list alone, another project, voiding": () =>
    world((w) => {
      const id = w.add(names(30), { project: 1 });
      assert.equal(w.settle().rows.length, 30);
      w.edit(id, { changedFiles: names(31), changedFilesMode: "replace" });
      assert.deepEqual(w.settle().skips.map((s) => [s.reason, s.project_id]), [["oversized", w.projects[1].id]]);
      w.void(id);
      assert.deepEqual(w.settle().skips, []);
      const renames = w.add(["a.ts"]);
      w.raw(renames, "changed_file_changes_json",
        JSON.stringify(names(31, "r").map((path) => ({ path, status: "modified" }))));
      assert.deepEqual(w.settle().rows, []);
    }),
  "voided: restored, completed, or given other files while voided": () =>
    world((w) => {
      const id = w.add(["a.ts"], { status: "in_progress" });
      w.void(id);
      assert.equal(w.settle().rows.length, 0);
      w.raw(id, "changed_files_json", '["b.ts"]');
      w.raw(id, "verification_json", '{"status":"failed"}');
      assert.equal(w.settle().rows.length, 0);
      w.void(id, false);
      assert.deepEqual(w.settle().stats.map((s) => [s.path_key, s.failed_count]), [["b.ts", 1]]);
    }),
  "a project deleted queues a delete of each Session": () =>
    world((w) => {
      const ids = [w.add(["a.ts"]), w.add(["b.ts"])];
      const kept = w.add(["a.ts"], { project: 1 });
      w.settle();
      w.store.deleteProject(w.projects[0].id, w.projects[0].name);
      const ops = all(w.db, "SELECT entity_id, op FROM record_changes WHERE entity_type = 'session'");
      for (const id of ids) assert.equal(ops.find((o) => o.entity_id === id).op, "delete");
      assert.deepEqual(w.settle().rows.map((r) => r.session_id), [kept]);
    }),
  "a Session moved to another project": () =>
    world((w) => {
      const id = w.add(["a.ts"]);
      w.settle();
      w.db.exec("PRAGMA foreign_keys = OFF");
      w.raw(id, "project_id", w.projects[1].id);
      assert.deepEqual(w.settle().stats.map((s) => s.project_id), [w.projects[1].id]);
    }),
  "only the title: no write (Z1)": () =>
    world((w) => {
      const id = w.add(names(5));
      w.settle();
      assert.deepEqual(w.writes(() => w.store.updateSessionTitle({ sessionId: id, title: "new" })), {
        session_paths: 0,
        path_stats: 0,
      });
    }),

  "F1 verification_json read in SQL stops the projection for every Session": () =>
    world(
      (w) => {
        const bad = w.add(["a.ts"]);
        w.raw(bad, "verification_json", "{");
        const good = w.add(["b.ts"]);
        for (let i = 0; i < 5; i += 1)
          assert.throws(() => settle(w.db, w.history.projection), /malformed JSON/);
        assert.equal(isProjectionCurrent(w.db, w.history.projection), false);
        assert.equal(all(w.db, "SELECT 1 FROM session_paths WHERE session_id = ?", good).length, 0);
      },
      { fault: "status-in-sql" },
    ),
  "F1b a status that is no text is rewritten every time": () =>
    world(
      (w) => {
        const id = w.add(["a.ts"]);
        w.raw(id, "verification_json", '{"status":5}');
        settle(w.db, w.history.projection);
        w.db.exec("DELETE FROM writes");
        for (let i = 0; i < 3; i += 1) {
          w.store.updateSessionTitle({ sessionId: id, title: `t${i}` });
          settle(w.db, w.history.projection);
        }
        const n = all(w.db, "SELECT COUNT(*) AS n FROM writes WHERE name = 'session_paths'")[0].n;
        assert.equal(n, 3, "three title changes, no path changed");
      },
      { fault: "status-in-sql" },
    ),
  "F2 derive_failed has no project: the completeness rule says complete": () =>
    world((w) => {
      const id = w.add(["a.ts"]);
      const throwing = { ...w.history.projection, derive: () => { throw new Error("a bug"); } };
      settle(w.db, throwing);
      assert.ok(isProjectionCurrent(w.db, throwing));
      assert.equal(stored(w.db).rows.length, 0);
      assert.deepEqual(all(w.db, "SELECT entity_id, reason, project_id FROM projection_skips"), [
        { entity_id: id, reason: "derive_failed", project_id: null },
      ]);
      const rule = "SELECT 1 FROM projection_skips WHERE name = 'session_paths' AND project_id = ?";
      assert.equal(all(w.db, rule, w.projects[0].id).length, 0, "the rule of the spec finds nothing");
      const fixed = rule.replace("project_id = ?", "(project_id = ? OR project_id IS NULL)");
      assert.equal(all(w.db, fixed, w.projects[0].id).length, 1);
    }),
  "F3 a write that leaves the counts alone still rewrites path_stats": async () => {
    const results = {};
    for (const fault of [undefined, "netted"])
      results[fault ?? "as in the spec"] = await world(
        (w) => {
          const id = w.add(names(20), { at: T2 });
          w.add(names(20), { at: T1 });
          w.settle();
          return {
            "a 20th name replaced": w.writes(() =>
              w.edit(id, { changedFiles: names(19), changedFilesMode: "replace" })),
            "confirmed 1 to 0": w.writes(() => w.raw(id, "changed_files_confirmed", 0)),
            "completed_at": w.writes(() => w.edit(id, { completedAt: T3 })),
          };
        },
        { fault },
      );
    return results;
  },
  "F4 finalize's 800 paths fit K = 800; one more by merge drops the whole Session": () =>
    world(
      (w) => {
        const files = names(200);
        const provenance = names(200, "p").map((path) => ({ path, sources: ["agent"] }));
        const changes = names(200, "n").map((path, i) => ({ path, status: "renamed", previousPath: `o${i}.ts` }));
        const result = w.store.finalizeSession({
          projectRoot: w.projects[0].root, idempotencyKey: "big", title: "t", summary: "s", changedFiles: files,
          changedFilesProvenance: provenance, changedFileChanges: changes, completedAt: T1,
          verification: { status: "passed" },
        });
        assert.equal(w.settle().rows.length, 800);
        w.edit(result.session.id, { changedFiles: ["one-more.ts"], changedFilesMode: "merge" });
        const { rows, skips } = w.settle();
        assert.deepEqual([rows.length, skips.map((s) => s.reason)], [0, ["oversized"]]);
      },
      { K: 800 },
    ),
  "F5 K paths the byte bound refuses": () =>
    world((w) => {
      // Both ends of 15 renames, every character escaped: 30 paths, more bytes than K * 6,003 + 2.
      const long = (i) => `${String.fromCharCode(1 + i)}${"\u0001".repeat(999)}`;
      const changes = Array.from({ length: 15 }, (_, i) => ({ path: long(i), status: "renamed", previousPath: long(i + 32) }));
      const id = w.add(["a.ts"]);
      w.raw(id, "changed_files_json", "[]");
      w.raw(id, "changed_file_changes_json", JSON.stringify(changes.map((c) => ({ ...c }))));
      const text = JSON.stringify(changes);
      const { skips } = w.settle();
      return { paths: 30, K: 30, bytes: Buffer.byteLength(text), bound: 30 * 6_003 + 2, skips: skips.map((s) => s.reason) };
    }),
  "F7 a permanent delete before a newer build's first slice meets counts of the older rule": () =>
    world((w) => {
      const id = w.add(names(21));
      w.settle();
      // Version 2 counts Sessions of more than 20 files; the rows are still those of version 1.
      const newer = createSessionPaths({ K: 30, version: 2, fault: "stats-count-broad" });
      const remove = () =>
        runImmediateTransaction(w.db, () => {
          w.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
          purgeSession(w.db, newer, id);
        });
      assert.throws(remove, /path_stats lost a row/);
      assert.equal(all(w.db, "SELECT 1 FROM sessions WHERE id = ?", id).length, 1, "the delete was refused");
      runImmediateTransaction(w.db, () => resetProjection(w.db, newer));
      remove();
    }),
  "F8 an older build's redaction leaves the paths of a projection stored at a higher version": () =>
    world((w) => {
      const id = w.add(["secret-name.ts"]);
      settle(w.db, createSessionPaths({ K: 30, version: 2 }));
      runImmediateTransaction(w.db, () => {
        w.raw(id, "changed_files_json", '["[redacted].ts"]');
        resetProjection(w.db, createSessionPaths({ K: 30, version: 1 }));
      });
      const left = all(w.db, "SELECT path_exact FROM session_paths").map((r) => r.path_exact);
      assert.deepEqual(left, ["secret-name.ts"], "no error, and the text is still there");
    }),
  "today's hotspots on the same malformed verification_json (the start point)": () =>
    world((w) => {
      w.raw(w.add(["a.ts"]), "verification_json", "{");
      w.store.syncSearchIndex();
      let answer;
      try {
        answer = `${w.store.getHotspots({ limit: 5, groupBy: "file" }).length} hotspots`;
      } catch (error) {
        answer = error.message;
      }
      return { answer };
    }),
  "F6 a rename to the same exact path, and '.' as a path": () =>
    world((w) => {
      const id = w.add(["a.ts"]);
      w.raw(id, "changed_file_changes_json", '[{"path":"a.ts","status":"renamed","previousPath":"./a.ts"}]');
      const self = w.settle().rows[0].rename_from_path;
      w.raw(id, "changed_files_json", '["."]');
      w.raw(id, "changed_file_changes_json", "[]");
      return { renameFromSelf: self, dotRow: w.settle().rows.map((r) => r.path_key) };
    }),
};

for (const [name, act] of Object.entries(CASES)) {
  try {
    const shown = await act();
    console.log(`ok   ${name}${shown ? `\n     ${JSON.stringify(shown)}` : ""}`);
  } catch (error) {
    process.exitCode = 1;
    console.log(`FAIL ${name}\n     ${String(error.stack).slice(0, 700)}`);
  }
}
