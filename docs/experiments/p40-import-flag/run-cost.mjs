// F. The other way: no column, and every reader works out `held` itself. The product's own list and word search over
// 100,000 synthetic rows, with the state stored, and with the same SQL rewritten to compute it.
//   node run-cost.mjs [rows]
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { flag, history, lib, mismatches, settle, versions } from "./lab.mjs";

const { check, finish } = await import("../p40-version-trigger/lib.mjs");
const ROWS = Number(process.argv[2] ?? 100_000);
const RUNS = 9;
flag.start(true);

/** Rows in chains: 70% alone, the others two to five long; in one chain of four the old row is active too. */
function build() {
  const machine = lib.newMachine("cost");
  const { db } = machine.store;
  versions.install(db, "A");
  flag.install(db);
  const below = history.random(11);
  const insert = db.prepare(`INSERT INTO knowledge (id, project_id, idempotency_key, kind, title, body, tags_json, references_json, status, created_at, updated_at, applies_to_json, supersedes_id)
    VALUES (?, ?, ?, 'gotcha', ?, ?, '[]', '[]', ?, ?, ?, '[]', ?)`);
  const filler = "A fictional rule about pumps, valves and pressure, long enough to look like a real note. ".repeat(4);
  db.exec("PRAGMA synchronous = OFF; BEGIN");
  let made = 0;
  const heads = [];
  while (made < ROWS) {
    const length = below(10) < 7 ? 1 : 2 + below(4);
    const both = length > 1 && below(4) === 0;
    let earlier = null;
    for (let at = 0; at < length && made < ROWS; at += 1, made += 1) {
      const id = `00000000-0000-4000-8000-${String(made).padStart(12, "0")}`;
      const time = new Date(Date.UTC(2026, 0, 1) + below(1e9)).toISOString();
      const state = at === length - 1 || (both && at === 0) ? "active" : "archived";
      insert.run(id, machine.projectId, id, `Rule ${made}`, made % 1000 === 0 ? `${filler}needle` : filler, state, time, time, earlier);
      earlier = id;
    }
    heads.push(earlier);
  }
  db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
  return { machine, heads };
}
/** `held` of the row `k`, from what the table says. An active row on a cycle with `k` is one that `k` reaches too. */
const HELD = `EXISTS (WITH RECURSIVE
    later(id) AS (SELECT s.id FROM knowledge s INDEXED BY idx_knowledge_supersedes WHERE s.supersedes_id = k.id AND s.project_id = k.project_id
      UNION SELECT s.id FROM later CROSS JOIN knowledge s INDEXED BY idx_knowledge_supersedes ON s.supersedes_id = later.id AND s.project_id = k.project_id)
  SELECT 1 FROM later CROSS JOIN knowledge y ON y.id = later.id WHERE y.status = 'active' AND NOT EXISTS (WITH RECURSIVE
    back(id) AS (SELECT k.supersedes_id UNION SELECT p.supersedes_id FROM back CROSS JOIN knowledge p ON p.id = back.id)
    SELECT 1 FROM back WHERE back.id = y.id))`;
/** The product's statements with the state computed: what every reader of \`status\` would have to become. */
function computing(store) {
  const prepare = store.db.prepare.bind(store.db);
  let rewritten = 0;
  store.db.prepare = (sql) => {
    if (!sql.includes("k.status = ?")) return prepare(sql);
    rewritten += 1;
    const shown = sql.replace("k.status = ?", `k.status IN ('active', 'archived') AND ? = CASE WHEN k.status = 'active' AND ${HELD} THEN 'archived' ELSE k.status END`);
    // Active rows alone can use the index; an archived list has to read both states.
    const active = prepare(sql.replace("k.status = ?", `k.status = ? AND NOT ${HELD}`));
    const other = prepare(shown);
    return new Proxy(active, {
      get: (target, name) => (typeof target[name] === "function" ? (...given) => (given.includes("archived") ? other : active)[name](...given) : target[name]),
    });
  };
  return { ...store, rewrites: () => rewritten };
}
const { machine, heads } = build();
const second = join(machine.folder, "stored.sqlite");
copyFileSync(machine.file, second);
const stored = new lib.WorkIntelligenceStore(second);
const timed = (run) => {
  const from = performance.now();
  const value = run();
  return { ms: performance.now() - from, value };
};
stored.db.exec("PRAGMA synchronous = OFF; BEGIN");
const whole = timed(() => settle(stored.db, heads));
stored.db.exec("COMMIT");
const { held } = stored.db.prepare("SELECT SUM(status_overridden) AS held FROM knowledge").get();
console.log(`${ROWS} rows, ${held} held; settling all ${heads.length} chains at once ${whole.ms.toFixed(0)} ms, ${whole.value.changed.length} rows changed`);
check("the stored value is the formula's in every row", mismatches(stored.db).length === 0 && held > 0);
computing(machine.store);

const READS = { "list, active": { status: "active" }, "list, archived": { status: "archived" }, "search by a word, active": { status: "active", query: "needle" } };
const totalOf = (answer) => answer.pageInfo.total;
const median = (list) => list.sort((x, y) => x - y)[Math.floor(list.length / 2)];
const times = {};
const same = [];
for (const [name, options] of Object.entries(READS)) {
  const [one, other] = [stored, machine.store].map((store) => {
    const all = Array.from({ length: RUNS }, () => timed(() => store.searchKnowledge({ projectId: machine.projectId, ...options })));
    return { ms: median(all.map(({ ms }) => ms)), value: all[0].value };
  });
  times[name] = [one.ms, other.ms];
  same.push(JSON.stringify([totalOf(one.value), one.value.items.map(({ id }) => id)]) === JSON.stringify([totalOf(other.value), other.value.items.map(({ id }) => id)]) && one.value.items.length > 0);
  console.log(`${name}: stored ${one.ms.toFixed(1)} ms, computed ${other.ms.toFixed(1)} ms (${(other.ms / one.ms).toFixed(1)} times), ${one.value.items.length} on the page of ${totalOf(one.value)}`);
}
const one = heads.slice(0, 200).map((head) => timed(() => settle(stored.db, [head])).ms);
console.log(`settling one chain: median ${median(one).toFixed(2)} ms`);
// One chain of 2,000 versions: far longer than any a person makes.
const link = stored.db.prepare("UPDATE knowledge SET supersedes_id = ?, status = 'active', status_overridden = 0 WHERE id = ?");
stored.db.exec("BEGIN");
const long = heads.slice(1000, 3000);
long.forEach((id, at) => link.run(long[at - 1] ?? null, id));
const slow = timed(() => settle(stored.db, [long.at(-1)]));
console.log(`settling a chain of ${long.length} versions: ${slow.ms.toFixed(0)} ms, ${slow.value.changed.length} rows held`);
stored.db.exec("ROLLBACK");
check("both ways answer the same rows and totals", same.every(Boolean), JSON.stringify(same));
check("wrong version: the same SQL without the computed part shows held rows as active", (() => {
  const plain = new lib.WorkIntelligenceStore(machine.file);
  const answer = plain.searchKnowledge({ projectId: machine.projectId, status: "active" }).pageInfo.total;
  plain.close();
  return answer - held === stored.searchKnowledge({ projectId: machine.projectId, status: "active" }).pageInfo.total;
})());
finish();
