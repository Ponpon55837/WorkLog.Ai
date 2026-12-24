// node run-kill.mjs: another process runs slices on a file and is killed at a random moment, again and again, while
// this one goes on writing; after each kill the table is completed and compared with the truth.
import { spawn } from "node:child_process";
import console from "node:console";
import { once } from "node:events";
import process from "node:process";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { randomOf } from "./history.mjs";
import { DatabaseSync } from "node:sqlite";
import { runProjectionSlice, resetProjection } from "../../../packages/storage/dist/projector/projector.js";
import { recordRefs } from "./projection.mjs";

if (process.argv[2] === "worker") {
  const db = new DatabaseSync(process.argv[3]);
  const definition = recordRefs();
  process.stdout.write("ready\n");
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    for (const work of ["changes", "walk"]) runProjectionSlice(db, definition, work, { maxEntities: 3 });
    Atomics.wait(nap, 0, 0, 1); // Leaves the other process a moment to take the write lock.
  }
}

const { World } = await import("./world.mjs");
const world = new World();
const random = randomOf(1);
const sessions = Array.from({ length: 40 }, () => world.session("alpha", ["Close #571", "Range #3-#6"]));
let partial = 0;
let wrong = 0;
for (let round = 0; round < 40; round += 1) {
  if (round % 4 === 0) resetProjection(world.db, world.definition);
  const child = spawn(process.execPath, ["--no-warnings", fileURLToPath(import.meta.url), "worker", world.file]);
  await once(child.stdout, "data");
  for (let write = 0; write < 6; write += 1) {
    const cited = sessions.filter(() => random() < 0.3);
    world.page("alpha", `p${Math.floor(random() * 5)}`, [["Rules", cited.slice(0, 15)]]);
    world.report("alpha", cited);
  }
  await setTimeout(random() * 12);
  child.kill("SIGKILL");
  await once(child, "exit");
  world.reopen();
  if (!world.current) partial += 1;
  world.drain(5);
  if (world.difference()) wrong += 1;
}
console.log(JSON.stringify({ kills: 40, leftUnfinished: partial, wrong }));
world.close();
process.exitCode = wrong ? 1 : 0;
