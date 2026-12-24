// C, power loss: does each file reach the disk before the other one relies on it? Linux with strace only.
// Truth: the system calls of a real process, not a setting. A commit of the trash file is the removal of its journal; what
// the main WAL has written and not yet flushed at that moment can be lost while the trash file's change stays.
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Trash } from "./trash.mjs";
import {
  addMarkedSession,
  check,
  FLAGS,
  openCopy,
  print,
  scratch,
  voidSession,
  WorkIntelligenceStore,
} from "./world.mjs";

if (FLAGS.child) {
  const store = new WorkIntelligenceStore(FLAGS.path);
  if (FLAGS.level) store.databaseHandle.exec(`PRAGMA synchronous = ${FLAGS.level}`);
  const trash = new Trash(store, FLAGS.trash);
  // A name nobody has: only a mark in the trace, so that opening is not judged.
  spawnSync("true");
  trash[FLAGS.child](FLAGS.id);
  process.kill(process.pid, "SIGKILL"); // closing would flush everything and hide the answer
}

const world = openCopy();
const { id } = addMarkedSession(world);
voidSession(world.store, id);
world.store.syncSearchIndex();
const { synchronous } = world.store.databaseHandle.prepare("PRAGMA synchronous").get();
check("產品的主檔連線現在是 synchronous=FULL（2），沒有人明寫", synchronous === 2, `讀到 ${synchronous}`);
const base = join(scratch, "sync.sqlite");
world.store.databaseHandle.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
copyFileSync(world.path, base);
world.trash = new Trash(world.store, join(scratch, "sync-trash.sqlite"));
const entry = world.trash.delete(id);
world.trash.close();
world.store.databaseHandle.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
world.store.close();

let runs = 0;
function trace(operation, level) {
  runs += 1;
  const [path, trash, log] = ["main", "trash", "log"].map((name) => join(scratch, `sync-${runs}-${name}`));
  copyFileSync(operation === "delete" ? base : world.path, path);
  if (operation !== "delete") copyFileSync(join(scratch, "sync-trash.sqlite"), trash);
  const flags = [
    `--child=${operation}`,
    `--path=${path}`,
    `--trash=${trash}`,
    `--id=${operation === "delete" ? id : entry}`,
  ];
  const calls = "trace=pwrite64,write,fsync,fdatasync,unlink,unlinkat";
  const node = [process.execPath, "--no-warnings", fileURLToPath(import.meta.url), ...flags, `--level=${level}`];
  const done = spawnSync("strace", ["-f", "-y", "-s", "0", "-e", calls, "-o", log, ...node], { encoding: "utf8" });
  if (done.error) throw done.error;
  const pending = { main: 0, trash: 0 };
  const steps = [];
  for (const line of readFileSync(log, "utf8").split("\n")) {
    const file = line.includes(`${path}-wal`) ? "main" : line.includes(`<${trash}>`) ? "trash" : undefined;
    if (file && /write/.test(line)) pending[file] += 1;
    else if (file && /f(data)?sync/.test(line)) {
      if (file === "main" && pending.main > 0) steps.push({ commit: "main", unflushedTrash: pending.trash });
      pending[file] = 0;
    } else if (/unlink/.test(line) && line.includes(`${trash}-journal`)) {
      steps.push({ commit: "trash", unflushedMain: pending.main, unflushedTrash: pending.trash });
    }
  }
  return steps;
}
const words = (steps) =>
  steps
    .map((step) => `${step.commit}${step.commit === "trash" ? `（主檔未落盤 ${step.unflushedMain}）` : ""}`)
    .join(" → ");

const deleting = trace("delete", "FULL");
const saved = deleting.findLastIndex(({ commit }) => commit === "trash");
check(
  "刪除：垃圾桶先落盤，主檔的提交在後",
  saved >= 0 &&
    deleting[saved].unflushedTrash === 0 &&
    deleting.slice(saved + 1).some(({ commit }) => commit === "main"),
  words(deleting),
);
const last = (steps) => steps.findLast(({ commit }) => commit === "trash");
const restoring = trace("restore", "FULL");
check("反悔：主檔落盤之後才清垃圾桶", last(restoring)?.unflushedMain === 0, words(restoring));
const wrong = trace("restore", "NORMAL");
check("錯版：主檔用 synchronous=NORMAL → 紅", last(wrong)?.unflushedMain > 0, words(wrong));
print("只看寫入與落盤的次序；磁碟自己說謊（回報落盤其實沒有）不在內。");
