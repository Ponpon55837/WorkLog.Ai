/* Runs slices of the prototype on a file until it is killed. */
import { DatabaseSync } from "node:sqlite";
import { runProjectionSlice } from "../../../packages/storage/dist/projector/projector.js";
import { createSessionPaths } from "./projection.mjs";

const db = new DatabaseSync(process.argv[2]);
const projection = createSessionPaths({ K: 30, version: Number(process.argv[3]) });
process.send("ready");
// The pause leaves the write lock free between slices; without it the writer beside this process starves.
const pause = new Int32Array(new SharedArrayBuffer(4));
for (;;) {
  for (const work of ["changes", "walk"]) runProjectionSlice(db, projection, work, { maxEntities: 2 });
  Atomics.wait(pause, 0, 0, 1);
}
