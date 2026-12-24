// node docs/experiments/p26-path-tails/run-limits.mjs : the limit (D) and paths past the two bounds (E)
import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { SearchRepository } from "../../../packages/storage/dist/search-repository.js";
import { deepPath, longPath } from "./data.mjs";
import { limitProblems } from "./limit.mjs";
import { World, tableProblems } from "./maintenance.mjs";
import { measure } from "./meter.mjs";
import { TailsRepository, attach, settings } from "./tails.mjs";

const print = (rows) => {
  const columns = Object.keys(rows[0]);
  console.log(`| ${columns.join(" | ")} |\n|${columns.map(() => " --- |").join("")}`);
  for (const row of rows) console.log(`| ${columns.map((column) => row[column]).join(" | ")} |`);
};

const measured = [];
const problems = limitProblems(new DatabaseSync(":memory:"), (row) => measured.push(row));
print(measured);

attach();
/** One document with one path in an otherwise empty project: what is stored, what it cost, what a read says. */
function onePath(name, path) {
  const world = new World("code");
  try {
    const project = world.addProject("deep");
    const id = world.finalize(world.store, project.root, ["other.ts"]);
    world.store.syncSearchIndex();
    const write = (files) => {
      world.setFiles(id, files);
      return measure(() => world.store.syncSearchIndex()).steps;
    };
    const plain = write(["one.ts"]);
    const added = write([path]);
    const { rows, bytes } = world.db
      .prepare(
        "SELECT COUNT(*) AS rows, SUM(octet_length(project_id) + octet_length(tail) + octet_length(head)) AS bytes FROM exp_path_tails",
      )
      .get();
    const read = (Repository) =>
      measure(() => new Repository(world.db).recall({ paths: ["leaf.ts"], projectId: project.id, limit: 5 }));
    const before = read(SearchRepository);
    const after = read(TailsRepository);
    const wrong = settings.mutant ? [] : tableProblems(world.db);
    const removed = write([]);
    return {
      result: {
        path: name,
        segments: path.split("/").length,
        bytes: Buffer.byteLength(path),
        "table rows": rows,
        "table bytes": bytes ?? 0,
        "write steps over a one-segment path": added - plain,
        "delete steps": removed,
        "read steps": after.steps,
        "old hits/state": `${before.value.hits.length}/${before.value.completeness.state ?? JSON.stringify(before.value.completeness)}`,
        "new hits/state": `${after.value.hits.length}/${after.value.completeness.state ?? JSON.stringify(after.value.completeness)}`,
      },
      wrong,
    };
  } finally {
    world.close();
  }
}

const paths = [
  ["8 segments", deepPath(8)],
  ["16 segments", deepPath(16)],
  ["32 segments", deepPath(32)],
  ["64 segments", deepPath(64)],
  ["65 segments", deepPath(65)],
  ["4,096 bytes", longPath(4096)],
  ["4,097 bytes", longPath(4097)],
  ["64 segments of 4,096 bytes", `${"x".repeat(3964)}/${deepPath(63)}`],
  ["2,048 segments", deepPath(2048)],
];
const deep = paths.map(([name, path]) => onePath(name, path));
print(deep.map((entry) => entry.result));
for (const { result, wrong } of deep) {
  for (const problem of wrong) problems.push(`${result.path}: ${problem}`);
  const past = result.segments > 64 || result.bytes > 4096;
  if (result["table rows"] !== (past ? 0 : result.segments))
    problems.push(`${result.path}: ${result["table rows"]} table rows`);
  if (result["table bytes"] > 64 * (4096 + 36)) problems.push(`${result.path}: ${result["table bytes"]} table bytes`);
  if (result["new hits/state"].endsWith("complete") === past)
    problems.push(`${result.path}: ${result["new hits/state"]}`);
}
settings.mutant = "no-limits";
const unbounded = onePath("wrong version without limits: 2,048 segments", deepPath(2048)).result;
settings.mutant = "";
print([unbounded]);
if (unbounded["table bytes"] <= 64 * (4096 + 36))
  problems.push("the wrong version without limits stays within the bound");

for (const problem of problems) console.log(`WRONG ${problem}`);
console.log(`wrong: ${problems.length}`);
process.exitCode = problems.length > 0 ? 1 : 0;
