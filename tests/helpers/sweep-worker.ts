// A process of its own that runs the sweep over F (#659). It does nothing else, so it ends when its event loop is empty.
//   slow <path>  each derive prints "deriving" and then holds the write lock for a while
//   idle <path>  starts the sweep, prints "started" and leaves the file open
import { DatabaseSync } from "node:sqlite";
import { startSweep } from "../../packages/storage/src/projector/sweep.js";
import { F } from "./projector-toy.js";

const [mode, path] = process.argv.slice(2) as [string, string];
const db = new DatabaseSync(path);
db.exec("PRAGMA busy_timeout = 5000");

if (mode === "slow") {
  startSweep(db, [
    {
      ...F,
      derive: (source, owner) => {
        process.stdout.write("deriving\n");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
        return F.derive(source, owner);
      },
    },
  ]);
  setInterval(() => undefined, 1_000);
} else {
  startSweep(db, [F]);
  process.stdout.write("started\n");
}
