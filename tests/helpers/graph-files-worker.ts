// A process of its own over a store's file, for the counts per file name the path projection keeps (#659).
//   write <path> <project root> <name>  on a line from stdin, finalizes Sessions while its sweep runs, then prints "done"
//   rebuild <path>                      opens the store, which upgrades it, and prints "slice" after each slice of the
//                                       build, waiting for a line before the next
import { createInterface } from "node:readline";
import type { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { letPass } from "./waits.js";

/** Sessions each writing process records. */
export const SESSIONS_PER_WRITER = 60;

const [mode, path, projectRoot, name] = process.argv.slice(2) as [string, string, string, string];
const input = createInterface({ input: process.stdin });
const line = () => new Promise<void>((resolve) => input.once("line", () => resolve()));

if (mode === "write") {
  const store = new WorkIntelligenceStore(path);
  store.startProjectionSweep();
  process.stdout.write("open\n");
  await line();
  for (let index = 0; index < SESSIONS_PER_WRITER; index += 1) {
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `${name}-${index}`,
      title: `Session ${name} ${index}`,
      summary: "Synthetic.",
      changedFiles: ["src/shared.ts", `src/${index % 7}.ts`, `src/${name}/${index}.ts`],
      verification: { status: "passed" },
      git: { branch: "main" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    // Between two writes the sweep of this process has its turn, beside the other process's writes.
    await letPass(1, "the sweep of this process has its turn between two writes");
  }
  process.stdout.write("done\n");
  store.close();
  process.exit(0);
} else if (mode === "rebuild") {
  const store = new WorkIntelligenceStore(path);
  const db: DatabaseSync = store.databaseHandle;
  for (;;) {
    runProjectionSlice(db, SESSION_PATHS, "walk", { maxEntities: 5 });
    process.stdout.write("slice\n");
    await line();
  }
}
