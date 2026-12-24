// B: files a delete, a VACUUM or a killed process leaves or uses on the way. Linux only (it reads /proc).
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { addMarkedSession, baseDatabase, byteOffsets, check, FLAGS, openCopy, print, voidSession } from "./world.mjs";
import { WorkIntelligenceStore } from "./world.mjs";

if (FLAGS.child) {
  const store = new WorkIntelligenceStore(FLAGS.path);
  if (FLAGS.child === "delete") store.deleteSession(FLAGS.id);
  else store.databaseHandle.exec("VACUUM");
  store.close();
  process.exit(0);
}
if (process.platform !== "linux") throw new Error("This script reads /proc and runs on Linux only.");

const { file: base } = await baseDatabase("S");
const start = (world, child, id) =>
  spawn(
    process.execPath,
    ["--no-warnings", fileURLToPath(import.meta.url), `--child=${child}`, `--path=${world.path}`, `--id=${id}`],
    {
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
const ended = (child) => new Promise((resolve) => child.on("exit", (code, signal) => resolve(signal ?? code)));
const pause = () => new Promise((resolve) => globalThis.setTimeout(resolve, 2));

function marked() {
  const world = openCopy(base);
  const { id } = addMarkedSession(world);
  voidSession(world.store, id);
  return { world, id };
}

/** The unlinked files a process holds open: SQLite's temporary files have no name anyone can list. */
function unnamedFiles(pid) {
  try {
    return readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
      const path = `/proc/${pid}/fd/${fd}`;
      const target = readlinkSync(path);
      return /\/#\d+ \(deleted\)$|etilqs/.test(target) ? [{ path, target }] : [];
    });
  } catch {
    return [];
  }
}

// 1. A process killed while the backup before the delete is being written.
{
  const { world, id } = marked();
  world.store.close();
  const backups = join(world.directory, "backups");
  const staged = () =>
    existsSync(backups)
      ? readdirSync(backups)
          .filter((name) => name.endsWith(".tmp"))
          .map((name) => join(backups, name, "snapshot.sqlite"))
          .filter(existsSync)
      : [];
  const child = start(world, "delete", id);
  const end = ended(child);
  while (child.exitCode === null && !staged().some((file) => statSync(file).size > 60 * 1048576)) await pause();
  child.kill("SIGKILL");
  const how = await end;
  const [left] = staged();
  const found = left ? byteOffsets(left).length : 0;
  print(
    `刪除前備份寫到一半被強制結束（${how}）：留下 ${left ? `${statSync(left).size} bytes 的暫存副本，字串 ${found} 處` : "無"}`,
  );
  check("中斷後的暫存副本帶有原文", how === "SIGKILL" && found > 0);
  const store = new WorkIntelligenceStore(world.path);
  check(
    "主檔沒有變：Session 還在",
    store.databaseHandle.prepare("SELECT 1 FROM sessions WHERE id = ?").get(id) !== undefined,
  );
  check("只重新開啟資料庫不會清掉它", staged().length === 1);
  store.createBackup();
  check("下一次備份會清掉它", staged().length === 0);
  store.close();
}

// 2. The temporary file of an in-place VACUUM, before (the Session is still there) and after the delete.
for (const [when, expected] of [
  ["刪除前", true],
  ["刪除後（產品現狀）", true],
  ["刪除後，先做 optimize", false],
]) {
  const { world, id } = marked();
  if (when !== "刪除前") world.store.deleteSession(id);
  if (when.includes("optimize"))
    world.store.databaseHandle.prepare("INSERT INTO search_fts(search_fts) VALUES ('optimize')").all();
  world.store.databaseHandle.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  world.store.close();
  const child = start(world, "vacuum", id);
  const end = ended(child);
  let size = 0;
  let found = 0;
  // Look once the file is as large as the database: then stop the process so that it can be read whole.
  while (child.exitCode === null && size === 0) {
    for (const { path } of unnamedFiles(child.pid)) {
      const now = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
      if (now > 80 * 1048576) {
        child.kill("SIGSTOP");
        size = statSync(path).size;
        found = byteOffsets(path).length;
        child.kill("SIGCONT");
        break;
      }
    }
    await pause();
  }
  await end;
  print(`VACUUM 的暫存檔，${when}：${size} bytes，字串 ${found} 處`);
  check(`VACUUM 暫存檔（${when}）${expected ? "含有" : "不含"}字串`, size > 0 && found > 0 === expected);
}
