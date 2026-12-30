// What the server answers each question's first call, on a copy of its database: `node probe.mjs <product tree> <worlds>`.
import console from "node:console";
import process from "node:process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { connect } from "../comprehension-rw/client.mjs";
import { TASKS } from "./tasks.mjs";
import { DONE_BEFORE } from "./worlds.mjs";

const [tree, worlds] = process.argv.slice(2, 4).map((path) => resolve(path));
for (const question of Object.keys(TASKS)) {
  const scenario = join(worlds, scenarioFolder(question));
  const { folder, request } = JSON.parse(readFileSync(join(scenario, "world.json"), "utf8"));
  const scratch = mkdtempSync(join(tmpdir(), "probe-"));
  cpSync(join(scenario, "seed.sqlite"), join(scratch, "db.sqlite"));
  const client = await connect(tree, scratch, join(scratch, "db.sqlite"));
  const said =
    question.endsWith("2") && question !== "p2"
      ? await client.finalize({ ...request, projectRoot: folder })
      : await client.read("work_recall", { projectRoot: folder, q: DONE_BEFORE.word });
  await client.close();
  console.log(`${question}: ${said}\n`);
}
