// E: does a backup still hold a deleted Session, and what goes with a backup that is deleted?
// The rule reads only the backup's own rows. Truth: the byte search for the Session's text, which knows no rows.
import { copyFileSync, mkdirSync, readdirSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectDatabaseBackup } from "../../../packages/storage/dist/backup.js";
import { Trash } from "./trash.mjs";
import {
  addMarkedSession,
  baseDatabase,
  byteOffsets,
  check,
  DatabaseSync,
  FLAGS,
  measure,
  mib,
  openCopy,
  print,
  voidSession,
} from "./world.mjs";

/**
 * "content": the Session is in it. "traces": it was deleted in this database, and the backup was made before the files
 * were cleared, so words of it may be left. "none". "unknown": it cannot be read, so nothing is claimed.
 */
function holds(file, sessionId) {
  // immutable: no side file is made next to a backup. A WAL beside it would be ignored, so then nothing is claimed.
  if ((statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0) return "unknown";
  let db;
  try {
    db = new DatabaseSync(`file:${encodeURI(file)}?mode=ro&immutable=1`, { readOnly: true });
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    if (!table.get("sessions")) return "unknown";
    if (db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(sessionId)) return "content";
    // Before the ledger existed a delete was only in the audit, and nothing ever cleared the files.
    const deleted =
      (table.get("session_deletion_audit") &&
        db.prepare("SELECT 1 FROM session_deletion_audit WHERE session_id = ?").get(sessionId)) !== undefined;
    if (!deleted) return "none";
    const states = table.get("trash_ledger")
      ? db.prepare("SELECT state FROM trash_ledger WHERE session_id = ? ORDER BY rowid DESC").all(sessionId)
      : [];
    return states[0]?.state === "purged" ? "none" : "traces";
  } catch {
    return "unknown";
  } finally {
    db?.close();
  }
}

const tier = FLAGS.tier ?? "S";
if (FLAGS.tier === undefined) {
  // ---- answers against the byte search ----
  const world = openCopy();
  const { store, directory } = world;
  const backups = join(directory, "backups");
  const newest = () => store.createBackup().created.fileName;
  const trash = new Trash(store, join(directory, "trash.sqlite"));
  const kept = join(directory, "kept"); // outside the product's rotation
  mkdirSync(kept);
  const take = (name) => copyFileSync(join(backups, newest()), join(kept, name));

  take("1 建立之前");
  const { id } = addMarkedSession(world);
  take("2 還在時");
  voidSession(store, id);
  take("3 作廢後");
  const entry = trash.delete(id);
  const automatic = readdirSync(backups).find((name) => name.includes("session-delete"));
  copyFileSync(join(backups, automatic), join(kept, "4 刪除前自動備份"));
  take("5 刪除後、清除前");
  trash.purge(entry);
  take("6 立即清除後");
  copyFileSync(join(kept, "2 還在時"), join(kept, "7 改名成 work-intelligence-manual-2030"));
  utimesSync(join(kept, "7 改名成 work-intelligence-manual-2030"), new Date("2030-01-01"), new Date("2030-01-01"));
  copyFileSync(join(kept, "2 還在時"), join(kept, "8 截斷的檔"));
  truncateSync(join(kept, "8 截斷的檔"), 4096 * 2);
  writeFileSync(join(kept, "9 不是資料庫"), "not a database");
  copyFileSync(join(kept, "1 建立之前"), join(kept, "A 旁邊有 WAL"));
  writeFileSync(join(kept, "A 旁邊有 WAL-wal"), "x".repeat(4152));

  const deletedAt = Date.now();
  print("| 備份 | 規則 | 位元組搜尋（真值） |");
  print("| --- | --- | --- |");
  const wrong = { name: 0, row: 0 };
  let right = true;
  for (const name of readdirSync(kept).filter((file) => !file.endsWith("-wal"))) {
    const file = join(kept, name);
    const answer = holds(file, id);
    const places = byteOffsets(file).length;
    print(`| ${name} | ${answer} | ${places} 處 |`);
    right &&= { content: places > 0, traces: true, none: places === 0, unknown: true }[answer];
    if (statSync(file).mtimeMs > deletedAt + 1000 && places > 0) wrong.name += 1;
    if (answer === "traces" && places > 0) wrong.row += 1;
  }
  check("規則說「沒有」的都找不到字，說「還在」的都找得到", right);
  check("錯版：用檔名或檔案時間判斷（刪除之後的就當沒有） → 紅", wrong.name > 0, `漏 ${wrong.name} 份`);
  check("錯版：只看 sessions 有沒有那一列 → 紅", wrong.row > 0, `漏 ${wrong.row} 份（刪除後、清除前的備份）`);
  const side = readdirSync(kept).filter((name) => /-(shm|journal)$/.test(name));
  check("看完之後備份旁邊沒有多出檔案", side.length === 0);

  // ---- every older schema ----
  const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../tests/fixtures/upgrade");
  const old = readdirSync(fixtures).filter((name) => name.endsWith(".sqlite"));
  const good = old.filter((name) => {
    const file = join(fixtures, name);
    const db = new DatabaseSync(`file:${file}?mode=ro&immutable=1`, { readOnly: true });
    const ids = db.prepare("SELECT id FROM sessions").all();
    db.close();
    const seen = ids.every((row) => holds(file, row.id) === "content" && byteOffsets(file, row.id).length > 0);
    return ids.length > 0 && seen && holds(file, "no-such-session") === "none";
  });
  check(`舊版結構的備份不必升級就能看（${old.length} 種）`, good.length === old.length, `${good.length} 種都對`);

  // ---- what is lost with each backup ----
  const lab = openCopy();
  const folder = join(lab.directory, "lab");
  mkdirSync(folder);
  const made = {};
  const step = (letter) => (made[letter] = addMarkedSession(lab, { key: letter, unit: "abcdefghijkl" }).id);
  const drop = (letter) => {
    voidSession(lab.store, made[letter], "abcdefghijkl");
    lab.store.deleteSession(made[letter]);
  };
  const save = (name) =>
    copyFileSync(join(lab.directory, "backups", lab.store.createBackup().created.fileName), join(folder, name));
  step("a");
  save("備份1");
  step("b");
  save("備份2");
  drop("a");
  step("c");
  save("備份3");
  drop("b");
  drop("c");
  step("d");
  const idsOf = (file) => {
    const db = new DatabaseSync(`file:${encodeURI(file)}?mode=ro&immutable=1`, { readOnly: true });
    const ids = db
      .prepare("SELECT id FROM sessions")
      .all()
      .map((row) => row.id);
    db.close();
    return ids;
  };
  const names = readdirSync(folder);
  const inBackup = new Map(names.map((name) => [name, new Set(idsOf(join(folder, name)))]));
  const inMain = new Set(
    lab.store.databaseHandle
      .prepare("SELECT id FROM sessions")
      .all()
      .map((row) => row.id),
  );
  const letterOf = Object.fromEntries(Object.entries(made).map(([letter, id_]) => [id_, letter]));
  const onlyIn = (name) =>
    [...inBackup.get(name)]
      .filter((one) => !inMain.has(one) && names.every((other) => other === name || !inBackup.get(other).has(one)))
      .map((one) => letterOf[one])
      .join("");
  const lost = names.map((name) => `${name}:${onlyIn(name) || "無"}`).join(" ");
  // a is in 1 and 2, b in 2 and 3, c only in 3, d in main.
  check("刪掉一份備份會永遠失去的 Session（主檔和其他備份都沒有）", lost === "備份1:無 備份2:無 備份3:c", lost);
  inBackup.delete("備份1");
  names.splice(names.indexOf("備份1"), 1);
  const next = names.map((name) => `${name}:${onlyIn(name) || "無"}`).join(" ");
  check("刪掉備份1之後要重算：備份2變成 a 的唯一一份", next === "備份2:a 備份3:c", next);
  trash.close();
}

// ---- work per backup ----
const { file, sessions } = await baseDatabase(tier);
const db = new DatabaseSync(`file:${file}?mode=ro&immutable=1`, { readOnly: true });
const { id: known } = db.prepare("SELECT id FROM sessions LIMIT 1 OFFSET 100").get();
db.close();
print(`\n每份備份的工作量：${tier}，${sessions} 筆，${mib(statSync(file).size)} MiB`);
print("| 看法 | 讀 KiB | 時間 ms |");
print("| --- | --- | --- |");
const row = (name, run) => {
  const spent = measure(run);
  print(`| ${name} | ${(spent.read / 1024).toFixed(0)} | ${spent.ms.toFixed(1)} |`);
  return spent;
};
holds(file, known);
const seek = row("規則：內容還在", () => holds(file, known));
row("規則：沒有", () => holds(file, "no-such-session"));
row("列出全部 Session id（算「失去什麼」）", () => {
  const all = new DatabaseSync(`file:${file}?mode=ro&immutable=1`, { readOnly: true });
  all.prepare("SELECT id FROM sessions").all();
  all.close();
});
if (tier !== "L") row("產品的完整檢查（inspectDatabaseBackup）", () => inspectDatabaseBackup(file));
check("答案對", holds(file, known) === "content" && holds(file, "no-such-session") === "none");
const scan = row("逐位元組搜尋", () => byteOffsets(file, "qqqqqqqqqqqq"));
check("規則讀不到 1 MiB，和備份大小無關", seek.read < 1048576 && scan.read >= statSync(file).size);
