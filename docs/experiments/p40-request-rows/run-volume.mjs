// node --no-warnings docs/experiments/p40-request-rows/run-volume.mjs   (needs python3)
// D. What the rows cost: rows, bytes in a file, virtual-machine steps of the page list; and what pruning them breaks.
// Truth: counts the script chose (pages, answered and waiting requests), and the same list statement without the rows.
/* global Buffer, URL */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { patchedProduct } from "./setup.mjs";
import { at, Report } from "../exit-open-requests/report.mjs";
import { exchange, Machine, onDisk, product, tick } from "./world.mjs";

const report = new Report("run-volume");
const next = await product(await patchedProduct());

/** `pages` written pages, each with `answered` settled and `waiting` pending requests. */
function filled({ pages, answered, waiting }) {
  const machine = new Machine(next, onDisk()).start();
  machine.db.exec("PRAGMA synchronous = OFF; BEGIN");
  const page = machine.db.prepare(
    `INSERT INTO knowledge_pages (id, project_id, slug, title, question, sections_json, version, created_at, updated_at)
     VALUES (?, ?, ?, 'Title', 'Question?', '[]', 1, ?, ?)`,
  );
  const request = machine.db.prepare(
    "INSERT INTO knowledge_page_update_requests (id, page_id, project_id, requested_at, answered_by) VALUES (?, ?, ?, ?, ?)",
  );
  const uuid = (kind, i) => `${kind}0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const time = (i) => new Date(Date.UTC(2029, 0, 1) + i * 60_000).toISOString();
  let made = 0;
  for (let p = 0; p < pages; p += 1) {
    page.run(uuid("a", p), machine.projectId, `page-${p}`, time(p), time(p));
    for (let i = 0; i < answered + waiting; i += 1, made += 1)
      request.run(uuid("b", made), uuid("a", p), machine.projectId, time(made), i < answered ? uuid("c", made) : null);
  }
  machine.db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
  return machine;
}

/** The statement the page list runs, as the store prepared it, with its arguments. */
function listStatement(machine) {
  const prepare = machine.db.prepare.bind(machine.db);
  let found;
  machine.db.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.includes("pending_requests_json")) return statement;
    return { all: (...args) => ((found = { sql, args }), statement.all(...args)) };
  };
  machine.store.listKnowledgePages({ projectRoot: machine.root });
  delete machine.db.prepare;
  return found;
}

const SIZES = [
  { pages: 5, answered: 0, waiting: 0 },
  { pages: 5, answered: 0, waiting: 1 },
  { pages: 5, answered: 1_000, waiting: 1 },
  { pages: 50, answered: 0, waiting: 0 },
  { pages: 50, answered: 0, waiting: 1 },
  { pages: 50, answered: 0, waiting: 3 },
  { pages: 50, answered: 10, waiting: 1 },
  { pages: 50, answered: 100, waiting: 1 },
];
const cases = [];
const table = [];
let without = "";
for (const size of SIZES) {
  at(JSON.stringify(size));
  const machine = filled(size);
  const { sql, args } = listStatement(machine);
  without = sql.replace(/k\.\*,[\s\S]*AS pending_requests_json/, "k.*");
  cases.push({ path: machine.path, sql, args }, { path: machine.path, sql: without, args });
  const bytes = Buffer.byteLength(JSON.stringify(machine.file()));
  const rows = size.pages * (size.answered + size.waiting);
  table.push({ ...size, rows, "file bytes": bytes });
  machine.store.close();
}
at("steps");
const { sqlite, results } = JSON.parse(
  execFileSync("python3", [fileURLToPath(new URL("./vmsteps.py", import.meta.url))], { input: JSON.stringify(cases) }),
);
table.forEach((row, i) => {
  const [rows, none] = [results[2 * i], results[2 * i + 1]];
  row["list steps"] = rows.steps;
  row["without the rows"] = none.steps;
  row["more per page"] = (rows.steps - none.steps) / row.pages;
});
console.table(table);
console.log(`plan (SQLite ${sqlite}): ${results[0].plan.join(" | ")}`);
const cost = (pages, answered, waiting) =>
  table.find((row) => row.pages === pages && row.answered === answered && row.waiting === waiting)["list steps"];
report.check("the replaced statement is the one without the rows", without.includes("SELECT k.* FROM"), without);
// One step for the whole list, not one per page or row: the last search ends on a row where it ended on the index's end.
report.check("1000 answered requests a page add at most one step to the list", cost(5, 1_000, 1) - cost(5, 0, 1) <= 1);
report.check("  and so do 10 and 100 at 50 pages", cost(50, 100, 1) - cost(50, 0, 1) <= 1 && cost(50, 10, 1) - cost(50, 0, 1) <= 1);
report.check(
  "the list reads the rows through the index alone",
  results.every(
    ({ plan }, i) =>
      i % 2 === 1 || plan.some((line) => line.includes("COVERING INDEX idx_knowledge_page_update_requests_page")),
  ),
  results[0].plan,
);

at("bytes");
const fileOf = (waiting) => table.find((row) => row.pages === 50 && row.waiting === waiting && row.answered === 0);
console.log(`bytes per waiting row in a file: ${(fileOf(3)["file bytes"] - fileOf(1)["file bytes"]) / 100}`);
const deep = table.find((row) => row.answered === 100);
console.log(`bytes per answered row in a file: ${(deep["file bytes"] - fileOf(1)["file bytes"]) / 5_000}`);

at("retention");
/** Two machines, one settled request: A has the answer, B's file from before it still has the request waiting. */
function settledOnA() {
  const a = new Machine(next).start();
  a.request();
  tick();
  const b = new Machine(next).adopt(a);
  const old = b.file();
  a.save(a.read().reviewToken);
  tick();
  return { a, b, old };
}
{
  const { a, b, old } = settledOnA();
  a.import(old);
  exchange(a, b);
  report.check("kept answers: an old file brings nothing back", a.pending().length === 0 && b.pending().length === 0);
}
{
  const { a, old } = settledOnA();
  a.db.exec("DELETE FROM knowledge_page_update_requests WHERE answered_by IS NOT NULL");
  a.import(old);
  report.check("CONTROL: pruned answers, whatever their age, come back as waiting", a.pending().length === 1);
}
{
  const a = new Machine(next).start();
  const count = (sql) => a.db.prepare(sql).get().n;
  // A standing page cannot be deleted, so this one is the user's own.
  const own = { projectRoot: a.root, slug: "own-page", title: "Own", question: "Own?" };
  const { page } = a.store.requestKnowledgePageUpdate(own);
  const old = a.file();
  a.store.deleteKnowledgePage(page.id);
  const left = count("SELECT count(*) AS n FROM knowledge_page_update_requests");
  const pages = count("SELECT count(*) AS n FROM knowledge_pages");
  a.import(old);
  report.check(
    "deleting the page deletes its rows, and an old file does not bring them back",
    pages === 0 && left === 0 && count("SELECT count(*) AS n FROM knowledge_page_update_requests") === 0,
    { pages, left },
  );
}
report.finish();
