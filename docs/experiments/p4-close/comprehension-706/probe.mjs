// What the server answers each question's first call, on a copy of its database:
// `node probe.mjs <tools> <product tree> <worlds>`, where <tools> is the folder of the comprehension-* tools (README.md).
import console from "node:console";
import process from "node:process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { TASKS } from "./tasks.mjs";
import { DONE_BEFORE, FEE } from "./worlds.mjs";

const FINALIZES = new Set(["w2", "w4", "n2"]);

const [tools, tree, worlds] = process.argv.slice(2, 5).map((path) => resolve(path));
const { scenarioFolder } = await import(pathToFileURL(join(tools, "comprehension-p3/grade.mjs")).href);
const { connect } = await import(pathToFileURL(join(tools, "comprehension-rw/client.mjs")).href);
for (const question of Object.keys(TASKS)) {
  const scenario = join(worlds, scenarioFolder(question));
  const { folder, request } = JSON.parse(readFileSync(join(scenario, "world.json"), "utf8"));
  const scratch = mkdtempSync(join(tmpdir(), "probe-"));
  cpSync(join(scenario, "seed.sqlite"), join(scratch, "db.sqlite"));
  const client = await connect(tree, scratch, join(scratch, "db.sqlite"));
  const said = FINALIZES.has(question)
    ? await client.finalize({ ...request, projectRoot: folder })
    : await client.read("work_recall", { projectRoot: folder, q: DONE_BEFORE.word });
  // What else a subject may read first: whether any of it shows the work or its decision.
  const others = [
    ["work_get_context", { projectRoot: folder }],
    ["work_get_context", { projectRoot: folder, task: DONE_BEFORE.word }],
    ["work_list_sessions", { projectRoot: folder }],
  ];
  const shows = [];
  for (const [operation, args] of others) {
    const text = await client.read(operation, args);
    const shown = text.includes(DONE_BEFORE.title) || text.includes(FEE.text);
    shows.push(`${operation}(${Object.keys(args).slice(1)}): ${shown ? "shows it" : text.slice(0, 60)}`);
  }
  await client.close();
  console.log(`${question}: ${said}\n  ${shows.join("\n  ")}\n`);
}
