// A process of its own for the two-process tests of the Knowledge pages' state. It prints "ready", and for each line from
// stdin does one part of its work and prints "done", until stdin ends.
//   write <db> <project root> <count>   finalizes `count` Sessions a part, every third of them completed before all others
//   request <db> <project root> <count> asks for an update of its page `count` times a part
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

let finalized = 0;
process.stdout.write("ready\n");
for await (const _line of input) {
  if (mode === "write")
    for (const end = finalized + Number(count); finalized < end; finalized += 1) finalize(finalized);
  else if (mode === "request")
    for (let index = 0; index < Number(count); index += 1)
      store.requestKnowledgePageUpdate({ projectRoot: target, slug: "architecture" });
  else store.importProjectData({ bundle: JSON.parse(readFileSync(target, "utf8")) as ProjectDataExport });
  process.stdout.write("done\n");
}
store.close();
