// Shared by the runners: the built product (`pnpm build` first), a scratch folder removed at exit, and one line per
// check. Exit code 0: every check holds; 1: some do not; 2: the script failed.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const dist = (name) => pathToFileURL(join(ROOT, "packages/storage/dist", name)).href;
export const { WorkIntelligenceStore, LATEST_SCHEMA_VERSION } = await import(dist("index.js"));
export const { LOCAL_DERIVED_FIELDS } = await import(dist("project-data-transfer.js"));
export const { PROJECT_DATA_EXPORT_COLUMNS, PROJECT_DATA_TABLES } = await import(
  pathToFileURL(join(ROOT, "packages/core/dist/index.js")).href
);

export const scratch = mkdtempSync(join(tmpdir(), "wi-p40-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
process.on("uncaughtException", (error) => {
  console.error("script failed:", error);
  process.exit(2);
});

let green = 0;
let red = 0;
export function check(name, holds, detail = "") {
  if (holds) green += 1;
  else red += 1;
  console.log(`${holds ? "ok " : "BAD"} ${name}${holds || !detail ? "" : `\n      ${detail}`}`);
  return holds;
}
export function finish() {
  console.log(`\n${green} ok, ${red} bad`);
  process.exitCode = red ? 1 : 0;
}

export function expect(result, outcome) {
  if (result?.outcome !== outcome) throw new Error(`Expected ${outcome}: ${JSON.stringify(result).slice(0, 400)}`);
  return result;
}

/** The product's own schema in a new file, and one tracked project. */
export function newMachine(name, projectName = "Fictional") {
  const folder = join(scratch, name);
  const root = join(folder, "work");
  mkdirSync(root, { recursive: true });
  const file = join(folder, "data.sqlite");
  const store = new WorkIntelligenceStore(file);
  const projectId = store.addProject(projectName, root).id;
  store.updateProject(projectId, { status: "tracked" });
  return { name, folder, root, file, store, projectId };
}

export function open(file) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA synchronous = OFF");
  return db;
}

export function finalize(machine, key, extra = {}) {
  const input = {
    projectRoot: machine.root,
    idempotencyKey: key,
    title: `Fictional ${key}`,
    summary: `Fictional summary of ${key}.`,
    workSummary: {
      outcomes: ["The valve holds."],
      scope: ["src"],
      decisions: [{ text: `Keep ${key} dry.`, origin: "agent_autonomous" }],
      verification: ["Checked."],
      nextSteps: [`Measure ${key}.`],
    },
    changedFiles: ["src/valve.ts"],
    verification: { status: "passed" },
    ...extra,
  };
  return expect(machine.store.finalizeSession(input), "finalized").session;
}

export function knowledge(machine, key, extra = {}) {
  const input = { projectRoot: machine.root, idempotencyKey: key, kind: "gotcha", title: key, body: `Body of ${key}.` };
  return expect(machine.store.recordKnowledge({ ...input, ...extra }), "knowledge_recorded").knowledge;
}
