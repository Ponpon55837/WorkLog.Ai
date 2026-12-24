// node run-cost.mjs: bytes per row and share of the file, one report of 10,000 sources, a walk of many such reports,
// the longest text under B, and what a finalize adds. Times are of this machine; run it with nothing beside it.
import { execFileSync } from "node:child_process";
import console from "node:console";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, URL } from "node:url";
import { copyRows, uuid } from "./bulk.mjs";
import { B, K, recordRefs } from "./projection.mjs";
import { World } from "./world.mjs";

const print = (name, facts) => console.log(name, JSON.stringify(facts));
const timed = (work) => {
  const start = performance.now();
  work();
  return Math.round((performance.now() - start) * 10) / 10;
};
const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const ids = (kind, count, from = 0) => Array.from({ length: count }, (_, n) => uuid(kind, from + n));
const bytesOf = (db, name) => db.prepare("SELECT SUM(pgsize) AS n FROM dbstat WHERE name = ?").get(name).n;

// 1. Bytes. A year of heavy use, with invented but plausible sizes: every id is a UUID.
{
  const world = new World();
  const session = world.session("alpha", ["Close #571"]);
  const page = world.page("alpha", "one", [["Rules", [session]]]);
  const report = world.report("alpha", [session]);
  const { id: item } = world.get("SELECT * FROM outstanding_items");
  const words = "Synthetic words that stand for a summary of ordinary length. ".repeat(12);
  copyRows(world.db, "sessions", session, 5_000, (n) => ({ id: uuid(9, n), idempotency_key: `s${n}`, summary: words }));
  copyRows(world.db, "knowledge_pages", page, 60, (n) => ({
    id: uuid(1, n),
    slug: `p${n}`,
    sections_json: JSON.stringify(
      Array.from({ length: 8 }, (_, s) => ({
        heading: `H${s}`,
        content: words,
        sourceSessionIds: ids(9, 12, n * 60 + s * 7),
      })),
    ),
  }));
  copyRows(world.db, "report_summaries", report, 400, (n) => ({
    id: uuid(2, n),
    executive_summary: words,
    source_session_ids_json: JSON.stringify(ids(9, n % 10 === 0 ? 400 : 60, n * 5)),
  }));
  copyRows(world.db, "outstanding_items", item, 8_000, (n) => ({
    id: uuid(3, n),
    source_session_id: uuid(9, n % 5_000),
    position: Math.floor(n / 5_000),
    text: n % 3 ? "Look at the layout again" : `Finish #${n}`,
    status: n % 5 ? "completed" : "pending",
  }));
  world.drain();
  world.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const table = bytesOf(world.db, "record_refs");
  const index = bytesOf(world.db, "idx_record_refs_dst");
  const file = world.get("PRAGMA page_count").page_count * world.get("PRAGMA page_size").page_size;
  const byType = Object.fromEntries(
    world.all("SELECT src_type AS t, COUNT(*) AS n FROM record_refs GROUP BY src_type").map((row) => [row.t, row.n]),
  );
  const rows = Object.values(byType).reduce((sum, n) => sum + n, 0);
  print("bytes", {
    ...{ rows, byType, table, index, perRow: Math.round((table + index) / rows) },
    ...{ file, factBytesPerRowNeeded: Math.round((4 * (table + index)) / rows) },
  });
  world.close();
}

// 2. One report at K, then all of its sources changed, then taken out; and a walk slice over 20 of them.
{
  const world = new World();
  const report = world.report("alpha", [world.session("alpha")]);
  const set = (list) =>
    world.run("UPDATE report_summaries SET source_session_ids_json = ? WHERE id = ?", JSON.stringify(list), report);
  world.drain();
  const times = { insert: [], same: [], change: [], remove: [] };
  for (let round = 0; round < 7; round += 1) {
    for (const [name, list] of [
      ["insert", ids(7, K)],
      ["same", ids(7, K)],
      ["change", ids(8, K)],
      ["remove", []],
    ]) {
      set(list);
      times[name].push(timed(() => world.slice("changes")));
    }
  }
  print(
    "report of 10,000 sources, median ms",
    Object.fromEntries(Object.entries(times).map(([k, v]) => [k, middle(v)])),
  );
  copyRows(world.db, "report_summaries", report, 20, (n) => ({
    id: uuid(2, n),
    source_session_ids_json: JSON.stringify(ids(7, K, n * K)),
  }));
  world.run("DELETE FROM projection_state");
  world.slice("changes");
  const ms = timed(() => world.slice("walk", 500));
  print("one walk slice (limit 500) over 20 such reports", { ms, perReport: Math.round(ms / 20) });
  world.close();
}

// 3. The most numbers a text of B bytes can name, before and after K cuts the expansion short.
{
  const world = new World();
  world.session("alpha", ["Close #571"]);
  let text = "";
  for (let n = 1_000_000; text.length < B - 20; n += 51) text += `#${n}-#${n + 50} `;
  world.drain();
  world.run("UPDATE outstanding_items SET text = ?", text);
  const { id } = world.get("SELECT id FROM outstanding_items");
  const owner = { type: "outstanding_item", id };
  const ms = (literal) => timed(() => recordRefs({ literal }).derive(world.db, owner));
  print("derive of one text under B, ms", {
    bytes: text.length,
    spec: [ms(true), ms(true)],
    cut: [ms(false), ms(false)],
  });
  world.close();
}

// 4. What a finalize adds: the statements of the slice that covers it, and their steps, by its next steps.
{
  const list = [];
  const world = new World();
  const cases = [];
  for (const steps of [0, 1, 5, 20]) {
    world.session(
      "alpha",
      Array.from({ length: steps }, (_, n) => (n % 2 ? `Step ${n}` : `Finish #${n + 50}`)),
    );
    const statements = [];
    const proxy = new Proxy(world.db, {
      get(db, name) {
        const value = db[name];
        if (name === "exec") return (sql) => db.exec(sql);
        if (name !== "prepare") return typeof value === "function" ? value.bind(db) : value;
        return (sql) => {
          const statement = db.prepare(sql);
          const call =
            (method) =>
            (...args) => {
              statements.push([sql, args]);
              return statement[method](...args);
            };
          return { all: call("all"), get: call("get"), run: call("run") };
        };
      },
    });
    world.db.exec("PRAGMA wal_checkpoint(TRUNCATE); SAVEPOINT s; ROLLBACK TO s; RELEASE s");
    const copy = join(world.directory, `finalize-${steps}.db`);
    world.db.exec(`VACUUM INTO '${copy}'`);
    const queued = world.get(
      `SELECT COUNT(*) AS n FROM record_changes WHERE revision > COALESCE((SELECT last_revision FROM projection_state), 0)`,
    ).n;
    if (steps === 0) {
      world.drain();
      continue;
    }
    world.framework.runProjectionSlice(proxy, world.definition, "changes", { maxEntities: 500 });
    cases.push({
      path: copy,
      name: `${steps} next steps`,
      statements: statements.filter(([sql]) => !/busy_timeout/.test(sql)),
    });
    list.push({ steps, queued, statements: statements.length });
  }
  const file = join(world.directory, "cases.json");
  writeFileSync(file, JSON.stringify(cases));
  const script = fileURLToPath(new URL("vmsteps.py", import.meta.url));
  const counted = JSON.parse(execFileSync("python3", [script, file], { encoding: "utf8" })).cases;
  counted.forEach((each, index) => print("finalize", { ...list[index], vmSteps: each.steps }));
  world.close();
}
