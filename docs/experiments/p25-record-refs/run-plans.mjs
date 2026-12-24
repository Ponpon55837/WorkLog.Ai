// node run-plans.mjs: the plans of the three reads and their steps beside 1,000 and 20,000 unrelated owners of each type.
import { execFileSync } from "node:child_process";
import console from "node:console";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { copyRows, uuid } from "./bulk.mjs";
import { issueKey, READS } from "./projection.mjs";
import { World } from "./world.mjs";

const worlds = [];
const cases = [];
let bad = 0;
for (const size of [1_000, 20_000]) {
  const world = new World();
  worlds.push(world);
  const q = world.session("alpha", ["Close #571"]);
  const page = world.page("alpha", "one", [["Rules", [q]]]);
  const report = world.report("alpha", [q]);
  const { id: item, project_id: project } = world.get("SELECT * FROM outstanding_items");
  copyRows(world.db, "knowledge_pages", page, size, (n) => ({
    id: uuid(1, n),
    slug: `p${n}`,
    sections_json: JSON.stringify([{ heading: "H", content: "C", sourceSessionIds: [uuid(9, n)] }]),
  }));
  copyRows(world.db, "report_summaries", report, size, (n) => ({
    id: uuid(2, n),
    source_session_ids_json: JSON.stringify([uuid(9, n)]),
  }));
  copyRows(world.db, "outstanding_items", item, size, (n) => ({
    id: uuid(3, n),
    position: n + 9,
    text: `#${n + 1000}`,
  }));
  world.drain();
  const reads = {
    "7a-1 pages": [READS.pages, [q, project]],
    "7a-2 pages": [READS.candidates, [q, "knowledge_page", "", 201]],
    "7a-2 reports": [READS.candidates, [q, "report", "", 201]],
    "7c items": [READS.candidates, [issueKey(project, 571), "outstanding_item", "", 201]],
  };
  for (const [name, [sql, args]] of Object.entries(reads)) {
    const plan = world.db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...args)
      .map((row) => row.detail);
    const seek = plan[0].includes("COVERING INDEX idx_record_refs_dst (dst_id=? AND src_type=?");
    if (!seek || plan.some((line) => /SCAN|TEMP B-TREE/.test(line))) bad += 1;
    if (size === 1_000) console.log(name, plan);
    cases.push({ path: world.file, name: `${name} @${size}`, statements: [[sql, args]] });
  }
}
const list = join(worlds[0].directory, "cases.json");
writeFileSync(list, JSON.stringify(cases));
const script = fileURLToPath(new URL("vmsteps.py", import.meta.url));
const { sqlite, cases: counted } = JSON.parse(execFileSync("python3", [script, list], { encoding: "utf8" }));
const half = counted.length / 2;
for (let index = 0; index < half; index += 1) {
  const [small, large] = [counted[index], counted[index + half]];
  if (small.steps !== large.steps) bad += 1;
  console.log(`${small.name}: ${small.steps} steps, ${large.name}: ${large.steps} (rows ${small.rows}, ${large.rows})`);
}
console.log(`steps counted by SQLite ${sqlite}; plans by ${process.versions.sqlite}`);
for (const world of worlds) world.close();
process.exitCode = bad ? 1 : 0;
