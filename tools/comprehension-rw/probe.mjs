// What a subject's repeat would be answered, on a copy of each database: `probe.mjs <tree> <worlds>`.
import console from "node:console";
import process from "node:process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { connect } from "./client.mjs";
import { SCENARIOS } from "./worlds.mjs";

const [tree, worlds] = process.argv.slice(2).map((path) => resolve(path));
for (const name of Object.keys(SCENARIOS)) {
  const dir = join(worlds, scenarioFolder(name));
  const scratch = mkdtempSync(join(tmpdir(), "probe-"));
  cpSync(join(dir, "seed.sqlite"), join(scratch, "db.sqlite"));
  const client = await connect(tree, scratch, join(scratch, "db.sqlite"));
  const { request } = JSON.parse(readFileSync(join(dir, "world.json"), "utf8"));
  console.log("==", name, await client.finalize(request));
  console.log("   context", await client.read("work_get_context", { projectRoot: request.projectRoot }));
  await client.close();
}
