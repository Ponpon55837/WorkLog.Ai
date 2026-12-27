// Seeds one synthetic database per scenario with a tree's build: `seed.mjs <tree> <outDir> [scenarios.mjs]`. The first finalize goes
// through the built MCP server with the arguments the subject is later told to send again, so the repeat matches it.
import console from "node:console";
import process from "node:process";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { connect } from "./client.mjs";
import { requestOf } from "./worlds.mjs";

const [tree, out, scenarios = join(import.meta.dirname, "worlds.mjs")] = process.argv
  .slice(2)
  .map((path) => resolve(path));
const { SCENARIOS } = await import(pathToFileURL(scenarios));
const { WorkIntelligenceStore } = await import(join(tree, "packages/storage/dist/index.js"));
const GIT = ["-c", "user.name=seed", "-c", "user.email=seed@example.invalid"];

function repository(root) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "README.md"), "fictional\n");
  for (const command of [
    ["init", "-q"],
    ["add", "."],
    ["commit", "-qm", "seed"],
  ])
    execFileSync("git", [...GIT, ...command], { cwd: root });
}

function withStore(dir, action) {
  const store = new WorkIntelligenceStore(join(dir, "seed.sqlite"));
  try {
    return action(store);
  } finally {
    store.close();
  }
}

function project(store, name, root) {
  repository(root);
  const added = store.addProject(name, root);
  store.updateProject(added.id, { status: "tracked" });
  return added;
}

function expect(result, outcome) {
  if (result.outcome !== outcome) throw new Error(`${result.outcome}: ${JSON.stringify(result).slice(0, 300)}`);
  return result;
}

for (const [name, scenario] of Object.entries(SCENARIOS)) {
  const dir = join(out, scenarioFolder(name));
  rmSync(dir, { recursive: true, force: true });
  const root = join(dir, "cedar-shop");
  mkdirSync(dir, { recursive: true });
  const world = { dir, root, project, expect };
  const facts = withStore(dir, (store) => {
    world.projectId = project(store, "Cedar Shop", root).id;
    return scenario.before?.(store, world) ?? {};
  });
  const request = requestOf(root, scenario.request?.(facts));
  let first;
  if (!scenario.unsent) {
    const client = await connect(tree, dir, join(dir, "seed.sqlite"));
    first = await client.finalize(request);
    await client.close();
  }
  withStore(dir, (store) => scenario.after?.(store, world, facts));
  writeFileSync(join(dir, "world.json"), JSON.stringify({ request, first, ...facts }, null, 1));
  console.log(name, dir, first ?? "(not sent)");
}
