/* node run-kill.mjs [seed] : a process that applies slices is killed (SIGKILL) while this one writes facts. */
import { fork } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { isProjectionCurrent, resetProjection } from "../../../packages/storage/dist/projector/projector.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { check, History, settle } from "./world.mjs";

const history = new History(Number(process.argv[2] ?? 1));
const child = fileURLToPath(new URL("./kill-child.mjs", import.meta.url));
let unfinished = 0;
let partial = 0;
let current = 0;
try {
  for (let i = 0; i < 200; i += 1) history.step();
  for (let round = 0; round < 60; round += 1) {
    for (let i = 0; i < 5; i += 1) history.step();
    runImmediateTransaction(history.db, () => resetProjection(history.db, history.projection));
    const worker = fork(child, [join(history.open.directory, "w.sqlite"), String(history.version)]);
    await new Promise((resolve) => worker.once("message", resolve));
    const gone = new Promise((resolve) => worker.once("exit", resolve));
    const until = Date.now() + history.next(60);
    while (Date.now() < until) history.finalize();
    worker.kill("SIGKILL");
    await gone;
    if (isProjectionCurrent(history.db, history.projection)) {
      current += 1;
      check(history.db, history.options);
    } else {
      unfinished += 1;
      if (history.db.prepare("SELECT 1 FROM session_paths LIMIT 1").get()) partial += 1;
    }
    settle(history.db, history.projection, 3);
    check(history.db, history.options);
  }
  history.finish();
  console.log(`60 kills: ${unfinished} left a build unfinished (${partial} with rows already written), ${current} were current; every one settled to the truth`);
} finally {
  history.close();
}
