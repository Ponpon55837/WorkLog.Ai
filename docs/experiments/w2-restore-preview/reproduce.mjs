// node docs/experiments/w2-restore-preview/reproduce.mjs
// The baseline, unchanged: the App's real controller, supervisor and child restore a backup while others write.
import { cpSync } from "node:fs";
import { join } from "node:path";
import { desktopCore, nativeStorage, restoreInApp, storage, world } from "../restore-location/world.mjs";
import { truthOf } from "./truth.mjs";

const at = (day) => new Date(Date.UTC(2026, 0, day)).toISOString();

/** Sessions are given as [key, completed day]; `then` writes after the backup was made. */
function make(folder, sessions, then = () => undefined) {
  const databasePath = join(folder.local, "work-intelligence.sqlite");
  const store = new storage.WorkIntelligenceStore(databasePath, { backup: { directory: folder.backups } });
  store.updateProject(store.addProject("Apiary", folder.local).id, { status: "tracked" });
  const add = ([key, day]) =>
    store.finalizeSession({
      projectRoot: folder.local,
      idempotencyKey: `session-key-${key}`,
      title: key,
      summary: key,
      completedAt: at(day),
      verification: { status: "passed", summary: "synthetic" },
    }).session.id;
  const ids = Object.fromEntries(sessions.map((session) => [session[0], add(session)]));
  const source = join(folder.root, "chosen.sqlite");
  store.exportTo(source);
  then({ store, add, ids });
  store.close();
  return { databasePath, source };
}

const write = (path, run) => {
  const store = new storage.WorkIntelligenceStore(path, { backup: { directory: join(path, "../unused") } });
  try {
    run(store);
  } finally {
    store.close();
  }
};
const total = (path) => {
  let sessions;
  write(path, (store) => (sessions = store.db.prepare("SELECT title FROM sessions ORDER BY title").all()));
  return sessions.map(({ title }) => title).join(",");
};

const changed = ({ store, add, ids }) => {
  store.updateSessionVerification(ids.A, { status: "failed", summary: "corrected" }, "web");
  store.setSessionVoid({ sessionId: ids.B, voided: true, reason: "wrong" });
  store.deleteSession(ids.B);
  add(["C", 1]);
};

{
  const folder = world();
  const { databasePath, source } = make(folder, [["A", 10], ["B", 11]], changed);
  console.log("1. totals:", `current ${total(databasePath)}`, `backup ${total(source)}`, "true", truthOf(databasePath, source));
  const { confirmDetail } = desktopCore.restoreMessages("zh-TW");
  console.log("   what the confirmation can say:", confirmDetail.match(/\{\w+\}/g).join(" "));
}
{
  const folder = world();
  const { databasePath, source } = make(folder, [["A", 10], ["B", 11]], changed);
  const run = await restoreInApp({
    world: folder,
    databasePath,
    source,
    storage: nativeStorage(),
    whileConfirming: () =>
      write(databasePath, (store) =>
        store.finalizeSession({
          projectRoot: folder.local,
          idempotencyKey: "session-key-D",
          title: "D",
          summary: "recorded while the dialog was open",
          completedAt: at(12),
        }),
      ),
  });
  const safety = run.result.safetyBackup && join(folder.backups, run.result.safetyBackup);
  console.log(`2. D recorded while confirming: ok=${run.ok} ${run.reason ?? ""}; now ${total(databasePath)}`);
  console.log(`   safety backup holds: ${safety ? total(safety) : "none"}; said to the person:`, Object.keys(run.result).join(" "));
}
{
  const folder = world();
  const { databasePath, source } = make(folder, [["A", 10], ["B", 11]], changed);
  const other = make(world(), [["X", 10], ["Y", 11]]).source;
  const run = await restoreInApp({
    world: folder,
    databasePath,
    source,
    storage: nativeStorage(),
    whileConfirming: () => cpSync(other, source),
  });
  console.log(`3. the file swapped while confirming, two Sessions each: ok=${run.ok} ${run.reason ?? ""}; now ${total(databasePath)}`);
}
