// B: what each clearing step costs. --tier=S|M|L (default S). Work first (SQLite's VM steps, bytes written); time apart.
import { statSync } from "node:fs";
import os from "node:os";
import process from "node:process";
import { addMarkedSession, baseDatabase, check, FLAGS, measure, mib, openCopy, print, voidSession } from "./world.mjs";

const tier = FLAGS.tier ?? "S";
const { file, sessions } = await baseDatabase(tier);
const world = openCopy(file);
const { store, path } = world;
const db = store.databaseHandle;
const wal = () => statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0;
const truncate = () => db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
const segments = () => db.prepare("SELECT count(DISTINCT segid) AS n FROM search_fts_idx").get().n;

print(
  `${tier}：${sessions} 筆 Session，主檔 ${mib(statSync(file).size)} MiB，Node ${process.version}，${os.cpus().length} 核 ${os.cpus()[0].model}`,
);
print("| 步驟 | VM 步數 | 寫入 MiB（所有檔案） | 其中 WAL MiB | 時間 ms |");
print("| --- | --- | --- | --- | --- |");
const lines = {};
/** One row. `sql` is counted by its own statement; a step with no single statement has no VM count. */
function line(name, run, sql) {
  const before = wal();
  let steps = "—";
  const spent = measure(() => {
    if (!sql) return run();
    const statement = db.prepare(sql);
    statement.all();
    steps = statement.stat("vmStep");
  });
  lines[name] = { ...spent, steps, wal: Math.max(0, wal() - before) };
  print(`| ${name} | ${steps} | ${mib(spent.written)} | ${mib(lines[name].wal)} | ${spent.ms.toFixed(0)} |`);
}
const OPTIMIZE = "INSERT INTO search_fts(search_fts) VALUES ('optimize')";

const marked = [0, 1, 2].map((index) => addMarkedSession(world, { key: `marked-${index}` }));
truncate();
// Voiding takes the Session out of the search index at the next sync, so each one is voided just before its own delete.
const voided = (index) => {
  voidSession(store, marked[index].id);
  return marked[index].id;
};
line("整庫備份一次（VACUUM INTO，含檢查）", () => store.createBackup());
line("作廢並刪除一筆（產品，含刪除前備份）", () => store.deleteSession(voided(0)));
truncate();
db.prepare("PRAGMA secure_delete = ON").get();
line("刪除一筆（同上，secure_delete 開）", () => store.deleteSession(voided(1)));
line("checkpoint(TRUNCATE)", undefined, "PRAGMA wal_checkpoint(TRUNCATE)");
print(`（optimize 之前搜尋索引有 ${segments()} 個區段）`);
line("FTS optimize（第一次）", undefined, OPTIMIZE);
line("之後的 checkpoint(TRUNCATE)", undefined, "PRAGMA wal_checkpoint(TRUNCATE)");
line("FTS optimize（沒有新的變更）", undefined, OPTIMIZE);
store.deleteSession(voided(2));
truncate();
line("FTS optimize（又刪一筆之後）", undefined, OPTIMIZE);
truncate();
line("VACUUM", undefined, "VACUUM");
line("VACUUM 之後的 checkpoint(TRUNCATE)", undefined, "PRAGMA wal_checkpoint(TRUNCATE)");
const size = statSync(path).size;
// secure_delete left on for every write, not only the delete: the same Sessions finalized with it off and on.
const { root } = addMarkedSession(world, { key: "writes" });
for (const mode of ["OFF", "ON"]) {
  db.prepare(`PRAGMA secure_delete = ${mode}`).get();
  truncate();
  line(`寫入 100 筆 Session，secure_delete ${mode}`, () => {
    for (let index = 0; index < 100; index += 1) {
      const text = `Synthetic ${index} of the write cost. `.repeat(20);
      const input = { projectRoot: root, idempotencyKey: `${mode}-${index}`, title: `Write ${index}`, summary: text };
      const files = Array.from({ length: 20 }, (_, file) => `src/area/file-${index}-${file}.ts`);
      const done = store.finalizeSession({ ...input, changedFiles: files, verification: { status: "passed" } });
      if (done.outcome !== "finalized") throw new Error(done.outcome);
      store.syncSearchIndex();
    }
  });
}
check(
  "備份與 VACUUM 都至少寫出一整個資料庫",
  ["整庫備份一次（VACUUM INTO，含檢查）", "VACUUM"].every((name) => lines[name].written > 0.8 * size),
);
check("只剩一個區段時，刪一筆之後的 optimize 仍然重寫整個索引", lines["FTS optimize（又刪一筆之後）"].wal > 1e6);
check("optimize 寫的比 VACUUM 少", lines["FTS optimize（又刪一筆之後）"].written < lines["VACUUM"].written);
store.close();
