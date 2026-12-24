/* node run-kill.mjs [seed] [rounds] : a process that applies slices is killed (SIGKILL) while this one writes facts. */
import { fork } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";
import { isProjectionCurrent, resetProjection } from "../../../packages/storage/dist/projector/projector.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { check, History, settle } from "./world.mjs";

const rounds = Number(process.argv[3] ?? 40);
const history = new History(Number(process.argv[2] ?? 1), { W: 3 });
const child = fileURLToPath(new URL("./kill-child.mjs", import.meta.url));
const seen = { unfinished: 0, partial: 0, current: 0 };
try {
  for (let i = 0; i < 120; i += 1) history.step();
  for (let round = 0; round < rounds; round += 1) {
    for (let i = 0; i < 4; i += 1) history.step();
    // Two rounds of three rebuild; the third kills while changes are applied.
    if (round % 3) runImmediateTransaction(history.db, () => (resetProjection(history.db, history.projection), history.db.exec("SELECT 1")));
    const worker = fork(child, [history.open.file, String(history.version)]);
    await new Promise((resolve) => worker.once("message", resolve));
    const gone = new Promise((resolve) => worker.once("exit", resolve));
    const until = Date.now() + history.next(60);
    while (Date.now() < until) {
      try {
        history.finalize();
      } catch (error) {
        if (!/^Changed file path/u.test(error.message)) throw error;
      }
    }
    worker.kill("SIGKILL");
    await gone;
    // As left by the dead process, seen by a new connection: each chunk has its full-text row and the reverse.
    const db = new DatabaseSync(history.open.file, { readOnly: true });
    const [{ n }] = db.prepare(`SELECT (SELECT COUNT(*) FROM p28_search_chunks WHERE id NOT IN (SELECT id FROM p28_search_fts_docsize))
      + (SELECT COUNT(*) FROM p28_search_fts_docsize WHERE id NOT IN (SELECT id FROM p28_search_chunks)) AS n`).all();
    db.close();
    if (n) throw new Error(`${n} rows of one table without the other after the kill`);
    if (isProjectionCurrent(history.db, history.projection)) {
      seen.current += 1;
      check(history.db, { W: 3 });
    } else {
      seen.unfinished += 1;
      if (history.db.prepare("SELECT 1 FROM p28_search_chunks LIMIT 1").get()) seen.partial += 1;
    }
    settle(history.db, history.projection, 3);
    check(history.db, { W: 3 });
  }
  history.finish();
  console.log(`${process.version}: ${rounds} kills: ${seen.unfinished} left work unfinished (${seen.partial} with rows already written), ${seen.current} were current; every one settled to the truth`);
} finally {
  history.close();
}
