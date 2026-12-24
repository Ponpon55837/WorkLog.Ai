/* node run-lock.mjs : the attempt to catch up beside other processes. Times are of this machine. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { CaseWorld } from "./case-world.mjs";
import { createReaders } from "./readers.mjs";

const child = async (...args) => {
  const process_ = fork(fileURLToPath(new URL("./lock-child.mjs", import.meta.url)), args.map(String));
  await once(process_, "message");
  return process_;
};
const timed = (act) => {
  const started = performance.now();
  const value = act();
  return { value, ms: performance.now() - started };
};
const parts = {
  async "another process holds the write lock"(w) {
    const p = w.project("p");
    w.settle();
    w.session(p, ["a.ts"]);
    const holder = await child("hold", w.file, 2_000);
    const gone = once(holder, "exit");
    const readers = w.readers();
    const times = [];
    for (let i = 0; i < 50; i += 1) {
      const { value, ms } = timed(() => readers.fileHistory({ project: p, paths: ["a.ts"] }));
      assert.deepEqual([readers.lastCatchUp, value.completeness.reason], ["busy", "behind"]);
      times.push(ms);
    }
    assert.ok(Math.max(...times) < 500, "a read waited for the lock");
    assert.equal(w.db.prepare("PRAGMA busy_timeout").get().timeout > 0, true, "the caller's own timeout is back");
    await gone;
    const after = readers.fileHistory({ project: p, paths: ["a.ts"] });
    assert.deepEqual([readers.lastCatchUp, after.completeness.state], ["current", "complete"]);
    return `50 reads while it was held, each busy then behind; the slowest ${Math.max(...times).toFixed(1)} ms; complete once it was let go`;
  },
  async "the time is up"(w) {
    const p = w.project("p");
    w.settle();
    const files = (n, s) => Array.from({ length: n }, (_, i) => `packages/m${i % 20}/src/area-${s}/file-${i}.ts`);
    w.db.exec("BEGIN");
    for (let s = 0; s < 400; s += 1) w.session(p, files(200, s));
    w.db.exec("COMMIT");
    const readers = w.readers();
    const { value, ms } = timed(() => readers.fileHistory({ project: p, paths: ["a.ts"] }));
    assert.deepEqual([readers.lastCatchUp, value.completeness.reason], ["out_of_time", "behind"]);
    let reads = 1;
    while (readers.fileHistory({ project: p, paths: ["a.ts"] }).completeness.state !== "complete") assert.ok((reads += 1) < 1_000);
    const out = [`80,000 rows behind, 50 ms allowed: ${ms.toFixed(0)} ms, behind; ${reads + 1} reads until complete`];
    for (const n of [200, 2_000]) {
      const slow = [];
      for (let i = 0; i < 5; i += 1) {
        w.session(p, files(n, `${n}-${i}`));
        slow.push(timed(() => w.readers({ catchUp: { budgetMs: 2 } }).fileHistory({ project: p, paths: ["a.ts"] })).ms);
      }
      out.push(`one Session of ${n} files, 2 ms allowed: ${slow.sort((a, b) => a - b).map((each) => each.toFixed(1)).join(", ")} ms`);
    }
    return out.join("\n     ");
  },
  async "two processes read and catch up beside a writer"(w) {
    const p = w.project("p");
    w.settle();
    const both = await Promise.all([child("read", w.file), child("read", w.file)]);
    const reports = both.map((each) => once(each, "message"));
    const exits = both.map((each) => once(each, "exit"));
    for (let i = 0; i < 400; i += 1) {
      const id = w.session(p, ["a.ts", `b${i}.ts`], { at: i });
      if (i % 5 === 4) w.void(id);
      await sleep(i % 4);
    }
    both.forEach((each) => each.send("stop"));
    const seen = (await Promise.all(reports)).map(([message]) => message.seen);
    assert.deepEqual((await Promise.all(exits)).map(([code]) => code), [0, 0]);
    const last = w.readers().fileHistory({ project: p, paths: ["a.ts"] });
    assert.deepEqual([last.completeness.state, last.files[0].totals.sessions], ["complete", 320]);
    return seen.map((each) => JSON.stringify(each)).join("\n     ");
  },
  async "shows: a read-only connection that is behind"(w) {
    const p = w.project("p");
    w.settle();
    w.session(p, ["a.ts"]);
    const db = new DatabaseSync(w.file, { readOnly: true });
    try {
      const ask = (catchUp) => createReaders(db, { projection: w.projection, catchUp }).fileHistory({ project: p, paths: ["a.ts"] });
      assert.throws(() => ask({}), /readonly database/);
      assert.equal(ask(false).completeness.reason, "behind");
      const told = db.prepare("SELECT 1 AS yes FROM pragma_database_list").get().yes;
      assert.equal(told, 1);
    } finally {
      db.close();
    }
    return "the attempt throws `attempt to write a readonly database`; without it the read answers behind";
  },
};
// One after another: a part that keeps this process busy would outlast the lock of the next.
for (const [name, act] of Object.entries(parts)) {
  const w = new CaseWorld();
  w.file = join(w.open.directory, "w.sqlite");
  try {
    console.log(`ok   ${name}\n     ${await act(w)}`);
  } catch (error) {
    process.exitCode = 1;
    console.log(`WRONG ${name}\n${error.stack}`);
  } finally {
    w.close();
  }
}
