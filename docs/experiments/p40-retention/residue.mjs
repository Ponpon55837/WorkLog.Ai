// B: where the text of a permanently deleted Session is still found, and which step clears which place.
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  addMarkedSession,
  baseDatabase,
  byteOffsets,
  check,
  FLAGS,
  DatabaseSync,
  FIELDS,
  markerOf,
  openCopy,
  placesInMain,
  print,
  UNIT,
  voidSession,
  WorkIntelligenceStore,
} from "./world.mjs";

function addNeighbours({ store, directory }) {
  const root = join(directory, "workspace-marked");
  const body = FIELDS.map((field) => `${markerOf(field).slice(0, 4)}aa`).join(" ");
  const known = { projectRoot: root, idempotencyKey: "neighbours", kind: "gotcha", title: "Neighbours", body };
  if (store.recordKnowledge(known).outcome !== "knowledge_recorded") throw new Error("Neighbours not recorded");
  store.syncSearchIndex();
  // One segment, so each marker follows its neighbour in it, as after any merge.
  optimize({ db: store.databaseHandle });
}

const { file: base } = await baseDatabase("S");

const secureDelete = ({ db }) => db.prepare("PRAGMA secure_delete = ON").get();
const optimize = ({ db }) => db.prepare("INSERT INTO search_fts(search_fts) VALUES ('optimize')").all();
const ftsOption = ({ db }) => db.prepare("INSERT INTO search_fts(search_fts, rank) VALUES ('secure-delete', 1)").all();
const checkpoint = (world) => (world.busy = world.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get().busy);
const vacuum = ({ db }) => db.exec("VACUUM");
/** What a Session goes through before it is deleted: its index segments are merged and its summary is edited. */
const rewrite = (world) => {
  optimize(world);
  const edited = world.store.updateSessionSummary({
    sessionId: world.id,
    idempotencyKey: "edited",
    mode: "replace",
    summary: "Edited summary.",
  });
  if (!/updated/.test(edited.outcome)) throw new Error(edited.outcome);
  world.store.syncSearchIndex();
  checkpoint(world);
};
const reader = (world) => {
  world.reader = new DatabaseSync(world.path, { readOnly: true });
  world.reader.exec("BEGIN");
  world.reader.prepare("SELECT count(*) FROM projects").get();
};
const maintain = (world) => {
  world.store.close();
  world.maintained = true;
};

// before: on the connection that deletes, before it deletes. after: once it has.
const CASES = [
  { name: "現在的產品", before: [], after: [], clean: false },
  { name: "checkpoint", before: [], after: [checkpoint], clean: false },
  { name: "FTS optimize ＋ checkpoint", before: [], after: [optimize, checkpoint], clean: false },
  { name: "VACUUM ＋ checkpoint", before: [], after: [vacuum, checkpoint], clean: false },
  { name: "secure_delete", before: [secureDelete], after: [], clean: false },
  { name: "secure_delete ＋ checkpoint", before: [secureDelete], after: [checkpoint], clean: false },
  {
    name: "secure_delete ＋ FTS secure-delete ＋ checkpoint",
    before: [secureDelete, ftsOption],
    after: [checkpoint],
    clean: false,
  },
  { name: "secure_delete ＋ optimize（不做 checkpoint）", before: [secureDelete], after: [optimize], clean: false },
  {
    name: "secure_delete ＋ optimize ＋ checkpoint",
    before: [secureDelete],
    after: [optimize, checkpoint],
    clean: true,
  },
  // The same step when the Session was rewritten while it lived: a merge of the index and an edit, secure_delete off.
  {
    name: "錯版：同上，但刪除前改過內容、合併過索引",
    first: rewrite,
    before: [secureDelete],
    after: [optimize, checkpoint],
    clean: false,
  },
  {
    name: "同一段歷史，secure_delete 從頭一直開著",
    open: secureDelete,
    first: rewrite,
    before: [],
    after: [optimize, checkpoint],
    clean: true,
  },
  {
    name: "同一段歷史，optimize ＋ VACUUM ＋ checkpoint",
    first: rewrite,
    before: [],
    after: [optimize, vacuum, checkpoint],
    clean: true,
  },
  { name: "optimize ＋ VACUUM ＋ checkpoint", before: [], after: [optimize, vacuum, checkpoint], clean: true },
  // Wrong versions of the two clean ones: right steps, wrong order, or a reader that keeps the WAL.
  { name: "錯版：刪完才開 secure_delete", before: [], after: [secureDelete, optimize, checkpoint], clean: false },
  { name: "錯版：先 VACUUM 再 optimize", before: [], after: [vacuum, optimize, checkpoint], clean: false },
  { name: "錯版：checkpoint 時有人在讀", before: [secureDelete, reader], after: [optimize, checkpoint], clean: false },
  // Clean here by what the rebuild happened to write over, not by a rule: the same steps on a small file are not (below).
  { name: "產品的 db:maintain（S 級）", before: [], after: [maintain], clean: true },
  { name: "產品的 db:maintain（幾乎空的資料庫）", small: true, before: [], after: [maintain], clean: false },
];

const only = FLAGS.case;
print("單位：含有特殊字串的頁數（主檔）或處數（其他檔案）。");
print("| 做法 | 主檔空閒頁 | 主檔搜尋區段 | 主檔其他表 | WAL | 刪除前自動備份 | 結論 |");
print("| --- | --- | --- | --- | --- | --- | --- |");
const results = [];
for (const [index, item] of CASES.entries()) {
  if (only !== undefined && Number(only) !== index) continue;
  const world = openCopy(item.small ? undefined : base);
  world.db = world.store.databaseHandle;
  item.open?.(world);
  const { id } = addMarkedSession(world);
  world.id = id;
  if (index === 0) {
    // Positive control: before the delete every field is found, and the live search index holds the markers.
    checkpoint(world);
    const places = placesInMain(world.path);
    check("對照：刪除前主檔的表格與搜尋區段都找得到字串", places.table > 0 && places.fts > 0);
    world.store.exportTo(join(world.directory, "export-before.sqlite"));
    world.store.writeProjectDataExport({ type: "all" }, join(world.directory, "export-before.json"));
    world.store.createBackup();
  }
  item.first?.(world);
  voidSession(world.store, id);
  // Written long before it is deleted: it is in the main file, not only in the WAL.
  checkpoint(world);
  for (const step of item.before) step(world);
  const deleted = world.store.deleteSession(id);
  for (const step of item.after) step(world);
  if (world.maintained) {
    const { maintainDatabase } = await import("../../../packages/storage/dist/database-maintenance.js");
    world.kept = maintainDatabase({ databasePath: world.path }).backupFileName;
  }
  const wal = byteOffsets(`${world.path}-wal`).length;
  // The WAL is judged by its bytes. The main file is judged as it is on disk now.
  const main = placesInMain(world.path);
  const backup = byteOffsets(join(world.directory, "backups", deleted.backupFileName)).length;
  const clean = main.free + main.fts + main.table + wal === 0;
  print(
    `| ${item.name} | ${main.free} | ${main.fts} | ${main.table} | ${wal} | ${backup} | ${clean ? "主檔與 WAL 乾淨" : "還在"} |`,
  );
  results.push({ item, main, wal, backup, clean, world });
  if (index === 0) {
    const at = (name) => byteOffsets(join(world.directory, name)).length;
    world.store.exportTo(join(world.directory, "export-after.sqlite"));
    world.store.writeProjectDataExport({ type: "all" }, join(world.directory, "export-after.json"));
    const after = world.store.createBackup().created.fileName;
    world.others = {
      刪除前做的手動備份: at(
        join(
          "backups",
          world.store.listBackups().backups.find((b) => b.kind === "manual" && b.fileName !== after).fileName,
        ),
      ),
      "刪除前自動備份（pre-session-delete）": backup,
      "刪除前匯出的 SQLite 檔": at("export-before.sqlite"),
      "刪除前匯出的 JSON 檔": at("export-before.json"),
      刪除後才做的手動備份: at(join("backups", after)),
      "刪除後才匯出的 SQLite 檔": at("export-after.sqlite"),
      "刪除後才匯出的 JSON 檔": at("export-after.json"),
    };
    // Closing the last connection copies the WAL back and removes it; the main file keeps what it had.
    world.store.close();
    const closed = placesInMain(world.path);
    world.closed = { ...closed, wal: existsSync(`${world.path}-wal`) };
    world.store = new WorkIntelligenceStore(world.path);
  }
  if (world.kept) world.keptCount = byteOffsets(join(world.directory, "backups", world.kept)).length;
  world.reader?.close();
  if (!world.maintained) world.store.close();
}
print();
for (const { item, clean, main, backup, world } of results) {
  check(`${item.name}：${item.clean ? "應該乾淨" : "應該還找得到"}`, clean === item.clean);
  if (backup === 0) check(`${item.name}：刪除前備份含有字串`, false);
  if (world.busy) print(`      checkpoint 回報 busy=${world.busy}：有人在讀時沒有做完，不能當成已清除`);
  if (world.kept)
    print(
      `      維護自己做的備份 ${world.keptCount} 處；主檔剩下的在 ${[...main.tables].join(", ") || (main.free > 0 ? "空閒頁" : "無")}`,
    );
}
const first = results.find(({ world }) => world.others)?.world;
if (first) {
  print("\n其他檔案（現在的產品，單位：處）");
  for (const [name, count] of Object.entries(first.others)) print(`  ${name}：${count}`);
  print(
    `  服務停止之後的主檔：空閒頁 ${first.closed.free}、搜尋區段 ${first.closed.fts}、其他表 ${first.closed.table}（${[...first.closed.tables].join(", ")}），WAL 檔${first.closed.wal ? "還在" : "已移除"}`,
  );
  check("刪除後才匯出的 JSON 不含字串", first.others["刪除後才匯出的 JSON 檔"] === 0);
  check("刪除後才做的備份仍含字串（搜尋區段）", first.others["刪除後才做的手動備份"] > 0);
}

// What the product keeps on purpose, and what the readers of the database can still see.
{
  const world = openCopy();
  const db = world.store.databaseHandle;
  const { id, root } = addMarkedSession(world);
  const copied = "wvjxqzkypqxz";
  const known = { projectRoot: root, idempotencyKey: "copied", kind: "gotcha", title: "Copied rule", sessionId: id };
  const recorded = world.store.recordKnowledge({ ...known, body: `Body ${markerOf("knowledge", copied)}.` });
  if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  voidSession(world.store, id);
  db.prepare("PRAGMA secure_delete = ON").get();
  world.store.deleteSession(id);
  optimize({ db });
  db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  const rows = (unit) =>
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'search_fts%'")
      .all()
      .filter(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()).includes(unit))
      .map(({ name }) => name);
  check("刪除後任何一張表都查不到被刪 Session 的字", rows(UNIT).length === 0, rows(UNIT).join(", "));
  check("從它整理出來的 Knowledge 內文照設計留著", rows(copied).length > 0, rows(copied).join(", "));
  world.store.close();
}

// The byte search itself: a search for the whole marker is the version that misses.
{
  const world = openCopy();
  const { id } = addMarkedSession(world);
  // Words that sort just before each marker and share its first four letters, as other records' words do.
  addNeighbours(world);
  voidSession(world.store, id);
  world.store.databaseHandle.prepare("PRAGMA secure_delete = ON").get();
  world.store.deleteSession(id);
  world.store.databaseHandle.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  const whole = [...FIELDS].map((field) => byteOffsets(world.path, markerOf(field)).length).reduce((a, b) => a + b, 0);
  const unit = byteOffsets(world.path, UNIT).length;
  check(
    "錯版：只搜尋完整字串會漏掉大部分（區段省略共同字首）",
    unit > 0 && whole * 4 < unit,
    `完整字串 ${whole} 處，重複單位 ${unit} 處`,
  );
  world.store.close();
}
