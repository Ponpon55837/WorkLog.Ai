/*
 * node run-indexes.mjs : every read of `queries.mjs` uses the index it is given for, answers as the truth with a hash of
 * 3 bits as well, and does not cost more beside 20,000 rows it does not want than beside 1,000,
 * except the completeness read (F9), which is reported as GROWS.
 */
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { h3, h48 } from "./projection.mjs";
import { given, directChildren, QUERIES } from "./queries.mjs";
import { truth } from "./truth.mjs";
import { all, facts, History, open, settle } from "./world.mjs";

let wrong = 0;
function fill(db, unrelated) {
  const insert = db.prepare(`INSERT INTO session_paths VALUES (:id, :project, :exact, :key, :kh, :eh, 1, :role, NULL,
    :files, :t, :seq, 'passed', :confirmed)`);
  const stat = db.prepare("INSERT OR IGNORE INTO path_stats VALUES (?, ?, 1, 0, 0, 1)");
  const skip = db.prepare("INSERT INTO projection_skips VALUES ('session_paths', 'session', ?, 'oversized', ?)");
  const row = (id, project, path, seq, more = {}) =>
    insert.run({
      id, project, exact: path, key: path, kh: h48(project, path), eh: h48(project, path), role: "changed", files: 3,
      t: 1e12 + seq, seq, confirmed: 1, ...more,
    });
  db.exec("BEGIN");
  for (let i = 0; i < 40; i += 1) row(`s${i}`, "p", "src/a.ts", 100 + i);
  stat.run("p", "src/a.ts");
  for (let i = 0; i < unrelated; i += 1) {
    row(`u${i}`, "p", `src/sub/${i}.ts`, 1_000 + i);
    stat.run("p", `src/sub/${i}.ts`);
    row(`q${i}`, "q", "src/a.ts", 100_000 + i);
    // The same path, newer, in rows the narrow reads do not want: a rename's old name, and broad Sessions.
    row(`r${i}`, "p", "src/a.ts", 200_000 + i, i % 2 ? { role: "rename" } : { files: 21 });
    skip.run(`k${i}`, "q");
  }
  db.exec("COMMIT");
}

const values = {
  project: "p", key: "src/a.ts", exact: "src/a.ts", keyHash: h48("p", "src/a.ts"), exactHash: h48("p", "src/a.ts"),
  session: "s7", t: 1e12 + 120, seq: 120, since: 1e12 + 100, limit: 6, from: "src/", to: "src0",
};
const steps = {};
for (const unrelated of [1_000, 20_000]) {
  const world = open();
  try {
    fill(world.db, unrelated);
    for (const [name, { sql, index }] of Object.entries(QUERIES)) {
      const statement = world.db.prepare(sql);
      statement.all(given(sql, values));
      (steps[name] ??= []).push(statement.stat("vmStep"));
      const plan = all(world.db, `EXPLAIN QUERY PLAN ${sql}`).map(({ detail }) => detail).join("; ");
      const used = plan.includes(index) && !plan.includes("SCAN") && !plan.includes("TEMP B-TREE");
      wrong += Number(!used);
      if (unrelated === 1_000) {
        const free = all(world.db, `EXPLAIN QUERY PLAN ${sql.replace(/INDEXED BY \w+/, "")}`);
        const same = free.map(({ detail }) => detail).join("; ") === plan;
        console.log(`${used ? "ok   " : "WRONG"} ${name}: ${plan}${same ? "" : `\n        without INDEXED BY: ${free[0].detail}`}`);
      }
    }
    const next = world.db.prepare(QUERIES["6c next member of a directory"].sql);
    assert.deepEqual(directChildren(next, "p", "src"), ["src/a.ts"]);
    (steps["6c whole listing of src"] ??= []).push(next.stat("vmStep"));
  } finally {
    world.store.close();
    rmSync(world.directory, { recursive: true, force: true });
  }
}
console.log("\nVM steps beside 1,000 | 20,000 unrelated rows");
for (const [name, [few, many]] of Object.entries(steps)) console.log(`${many > few * 1.1 ? "GROWS" : "ok   "} ${name}: ${few} | ${many}`);

// The answers, on random histories, with a hash of 3 bits: every page walk equals the truth's rows in order.
let compared = 0;
for (let seed = 500; seed < 506; seed += 1) {
  const history = new History(seed, { bits: 3 });
  try {
    for (let i = 0; i < 150; i += 1) history.step();
    settle(history.db, history.projection);
    const { rows, stats } = truth(facts(history.db), history.options);
    const walk = (name, own) => {
      const { sql } = QUERIES[name];
      const statement = history.db.prepare(sql);
      const found = [];
      for (let at = { t: Number.MAX_SAFE_INTEGER, seq: 0 }; ;) {
        const page = statement.all(given(sql, { ...own, ...at, limit: 2 }));
        found.push(...page.map((row) => row.session_id));
        if (page.length < 2) return found;
        at = { t: page[1].completed_at, seq: page[1].session_walk_seq };
      }
    };
    const newest = (list) =>
      list
        .sort((a, b) => b.completed_at - a.completed_at || b.session_walk_seq - a.session_walk_seq)
        .map((row) => row.session_id);
    for (const row of rows) {
      const { project_id: project, path_key: key, path_exact: exact } = row;
      const own = { project, key, exact, keyHash: h3(project, key), exactHash: h3(project, exact) };
      const ofKey = rows.filter((r) => r.project_id === project && r.path_key === key && r.key_head === 1);
      assert.deepEqual(walk("6a key page", own), newest([...ofKey]));
      assert.deepEqual(
        walk("6a exact page", own),
        newest(rows.filter((r) => r.project_id === project && r.path_exact === exact)),
      );
      assert.deepEqual(
        walk("6b/6c newest of a path, after a cursor", own),
        newest(ofKey.filter((r) => r.role === "changed" && r.file_count <= 20)),
      );
      compared += 3;
    }
    const next = history.db.prepare(QUERIES["6c next member of a directory"].sql);
    for (const project of new Set(stats.map((s) => s.project_id))) {
      const keys = stats.filter((s) => s.project_id === project).map((s) => s.path_key);
      const parent = (key) => (key.lastIndexOf("/") < 0 ? "." : key.slice(0, key.lastIndexOf("/")) || "/");
      for (const directory of new Set(keys.map(parent))) {
        const wanted = keys.filter((key) => parent(key) === directory).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
        assert.deepEqual(directChildren(next, project, directory), wanted, directory);
        compared += 1;
      }
    }
  } finally {
    history.close();
  }
}
console.log(`\nanswers with a 3-bit hash: ${compared} reads equal the truth`);
process.exitCode = wrong ? 1 : 0;
