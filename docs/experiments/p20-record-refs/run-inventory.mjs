// node docs/experiments/p20-record-refs/run-inventory.mjs [--table]
// 1. Each column of the migrated schema is judged once.  2. No column judged "not a reference" holds the id of a record
// in a database written through the product.  3. Each named write is at its line.  --table prints the README's tables.
import console from "node:console";
import { readFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { parseArgs } from "node:util";
import { CASES } from "./cases.mjs";
import { NOT_A_REFERENCE, OTHER_ISSUE_TEXTS, REFERENCES } from "./inventory.mjs";
import { World } from "./world.mjs";

/** Tables whose rows are records something may refer to. */
const RECORDS = [
  "sessions",
  "knowledge",
  "knowledge_pages",
  "report_summaries",
  "knowledge_candidates",
  "outstanding_items",
  "session_decisions",
];
const KINDS = { edge: "有角色", gap: "缺口", exclude: "排除" };
const HEADINGS = { shape: "內容形狀", writers: "寫入點", readers: "現在的讀者" };

const { values } = parseArgs({ options: { table: { type: "boolean", default: false } } });
const world = new World();
const problems = [];

const inSchema = world.db
  .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
  .all()
  .flatMap(({ name }) =>
    world.db
      .prepare("SELECT name FROM pragma_table_xinfo(?)")
      .all(name)
      .map((column) => `${name}.${column.name}`),
  );
const plain = Object.entries(NOT_A_REFERENCE).flatMap(([table, columns]) =>
  columns.split(" ").map((column) => `${table}.${column}`),
);
const judged = [...REFERENCES.map(([column]) => column), ...plain];
for (const column of inSchema) if (!judged.includes(column)) problems.push(`not judged: ${column}`);
for (const [at, column] of judged.entries()) {
  if (!inSchema.includes(column)) problems.push(`not in the schema: ${column}`);
  if (judged.indexOf(column) !== at) problems.push(`judged twice: ${column}`);
}
for (const column of OTHER_ISSUE_TEXTS) if (!inSchema.includes(column)) problems.push(`not in the schema: ${column}`);

const { steps } = CASES.find((entry) => entry.name === "each role once");
for (const step of steps) if (world.apply(step) !== "done") problems.push(`refused: ${JSON.stringify(step)}`);
const projectRoot = world.store.listProjects()[0].rootPath;
world.store.requestOutstandingCleanup({ projectRoot });
world.store.requestAgentReview({ projectRoot });
const ids = RECORDS.flatMap((table) =>
  world.db
    .prepare(`SELECT id FROM ${table}`)
    .all()
    .map((row) => row.id),
);
const scanned = new Set();
for (const column of plain) {
  const [table, name] = column.split(".");
  if (name === "id" || table.startsWith("search_fts")) continue;
  const cells = world.db.prepare(`SELECT ${name} AS value FROM ${table} WHERE ${name} IS NOT NULL`).all();
  if (cells.length > 0) scanned.add(column);
  const held = cells.find(({ value }) => ids.some((id) => String(value).includes(id)));
  if (held) problems.push(`holds the id of a record: ${column}: ${String(held.value).slice(0, 120)}`);
}
world.close();

let positions = 0;
for (const [column, , , writers] of REFERENCES)
  for (const [, file, lines] of writers.matchAll(/([\w-]+\.ts):([\d,]+)/g)) {
    const text = readFileSync(new URL(`../../../packages/storage/src/${file}`, import.meta.url), "utf8").split("\n");
    for (const line of lines.split(",").map(Number)) {
      positions += 1;
      const near = text.slice(line - 1, line + 2).join(" ");
      if (!new RegExp(`(INTO|UPDATE)\\s+${column.split(".")[0]}\\b`).test(near))
        problems.push(`no write of ${column} at ${file}:${line}`);
    }
  }

if (values.table)
  for (const [kind, title] of Object.entries(KINDS)) {
    const rows = REFERENCES.filter((row) => row[1] === kind);
    console.log(`\n### ${title}（${rows.length} 欄）\n`);
    const last =
      kind === "edge" ? ["src_type / role / slot", "擁有者", "備註"] : kind === "gap" ? ["擁有者", "說明"] : ["理由"];
    const head = ["表.欄位", ...Object.values(HEADINGS), ...last];
    console.log(`| ${head.join(" | ")} |\n|${head.map(() => " --- |").join("")}`);
    for (const [column, , shape, writers, readers, role, owner, remark] of rows)
      console.log(
        `| ${[`\`${column}\``, shape, writers, readers, ...[role, owner, remark].slice(-last.length)].join(" | ")} |`,
      );
  }
else {
  const count = (kind) => REFERENCES.filter((row) => row[1] === kind).length;
  console.log(
    `${inSchema.length} columns: ${count("edge")} with a role, ${count("gap")} gaps, ${count("exclude")} left out, ${plain.length} not a reference`,
  );
  console.log(`${scanned.size} "not a reference" columns had data; ${positions} write positions looked up`);
}
for (const problem of problems) console.log(`PROBLEM ${problem}`);
process.exitCode = problems.length > 0 ? 1 : 0;
