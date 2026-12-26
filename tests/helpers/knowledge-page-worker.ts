// A process of its own for the two-process tests of the Knowledge pages' state. It prints "ready", and on a line from
// stdin does its work and prints "done".
//   write <db> <project root> <count>   finalizes `count` Sessions, every third of them completed before all others
//   import <db> <bundle file>           imports an exported project
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { WorkIntelligenceStore, type ProjectDataExport } from "../../packages/storage/src/index.js";

const [mode, path, target, count] = process.argv.slice(2) as [string, string, string, string];
const store = new WorkIntelligenceStore(path);
const input = createInterface({ input: process.stdin });

function finalize(index: number): void {
  const month = index % 3 === 0 ? "2020-01" : "2030-01";
  const saved = store.finalizeSession({
    projectRoot: target,
    idempotencyKey: `other-${index}`,
    title: `Session of the other process ${index}`,
    summary: "Fictional summary.",
    completedAt: `${month}-01T00:00:00.${String(index).padStart(3, "0")}Z`,
    changedFiles: ["src/cited.ts"],
    verification: { status: "passed" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
  });
  if (saved.outcome !== "finalized") throw new Error(saved.outcome);
}

process.stdout.write("ready\n");
await new Promise<void>((resolve) => input.once("line", () => resolve()));
if (mode === "write") for (let index = 0; index < Number(count); index += 1) finalize(index);
else store.importProjectData({ bundle: JSON.parse(readFileSync(target, "utf8")) as ProjectDataExport });
store.close();
process.stdout.write("done\n");
input.close();
