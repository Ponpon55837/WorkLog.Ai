// A process of its own for the projector concurrency tests.
//   hold <path>   takes the write lock (prints "held"), and on a line from stdin writes an item and commits
//   sweep <path>  on a line from stdin, runs one-row slices of F until it is current (waiting for a line after its
//                 first) and prints what it applied
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { isProjectionCurrent, runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { addItem, F } from "./projector-toy.js";

const [mode, path] = process.argv.slice(2) as [string, string];
const db = new DatabaseSync(path);
db.exec("PRAGMA busy_timeout = 5000");
const input = createInterface({ input: process.stdin });
const line = () => new Promise<void>((resolve) => input.once("line", () => resolve()));
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

if (mode === "hold") {
  db.exec("BEGIN IMMEDIATE");
  process.stdout.write("held\n");
  await line();
  addItem(db, "from-holder");
  db.exec("COMMIT");
  process.stdout.write("committed\n");
} else {
  const applied: string[] = [];
  const recording = {
    ...F,
    derive: (source: DatabaseSync, owner: { type: string; id: string }) => {
      applied.push(owner.id);
      pause(2);
      return F.derive(source, owner);
    },
  };
  process.stdout.write("held\n");
  await line();
  let busy = 0;
  let units = 0;
  while (!isProjectionCurrent(db, F)) {
    const result = runProjectionSlice(db, recording, "changes", { maxEntities: 1 });
    if (result.busy) busy += 1;
    else {
      // After its first slice each sweeper waits for the other to have had one too.
      if (units === 0 && result.units > 0) {
        process.stdout.write("took\n");
        await line();
      }
      units += result.units;
    }
    // Outside the lock, so the other one gets its turn.
    pause(1);
  }
  process.stdout.write(`${JSON.stringify({ applied, busy, units })}\n`);
}
db.close();
process.exit(0);
