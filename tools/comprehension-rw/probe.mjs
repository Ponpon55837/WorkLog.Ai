// What a subject's repeat would be answered, on a copy of each database: `probe.mjs <tree> <worlds> [scenarios.mjs]`.
import console from "node:console";
import process from "node:process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { connect } from "./client.mjs";

const [tree, worlds, scenarios = join(import.meta.dirname, "worlds.mjs")] = process.argv
  .slice(2)
  .map((path) => resolve(path));
const { SCENARIOS } = await import(pathToFileURL(scenarios));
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
