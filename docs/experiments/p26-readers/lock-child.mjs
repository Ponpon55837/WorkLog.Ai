/* What another process does to the file: hold the write lock, or read in a loop. */
import { DatabaseSync } from "node:sqlite";
import { setImmediate, setTimeout } from "node:timers";
import { createSessionPaths } from "./projection.mjs";
import { createReaders } from "./readers.mjs";

const [role, file, ms] = process.argv.slice(2);
const db = new DatabaseSync(file);
db.exec("PRAGMA synchronous = OFF; PRAGMA busy_timeout = 5000");
if (role === "hold") {
  db.exec("BEGIN IMMEDIATE");
  process.send("held");
  setTimeout(() => (db.exec("ROLLBACK"), process.disconnect()), Number(ms));
} else {
  const readers = createReaders(db, { projection: createSessionPaths(), catchUp: { maxEntities: 3 } });
  const seen = {};
  let going = true;
  process.on("message", () => (going = false));
  process.send("ready");
  const facts = db.prepare("SELECT COUNT(*) AS added, COUNT(voided_at) AS gone FROM sessions");
  const turn = () => {
    const before = facts.get();
    const answer = readers.fileHistory({ project: { id: "p", name: "p", rootPath: "/x" }, paths: ["a.ts"], limit: 2 });
    const after = facts.get();
    const state = answer.completeness.reason ?? "complete";
    const total = answer.files[0].totals.sessions;
    // The writer only adds and voids, so the count of the read's own snapshot lies between these two.
    if (state === "complete" && (total < before.added - after.gone || total > after.added - before.gone))
      throw new Error(`complete with ${total}: ${JSON.stringify({ before, after })}`);
    for (const key of [state, `catch-up ${readers.lastCatchUp}`]) seen[key] = (seen[key] ?? 0) + 1;
    if (going) setImmediate(turn);
    else process.send({ seen }, () => process.disconnect());
  };
  turn();
}
