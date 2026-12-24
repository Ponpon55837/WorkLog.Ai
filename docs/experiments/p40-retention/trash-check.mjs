// C: the separate file under every order and crash. Truth: a dump of every table before the delete, and the byte search;
// neither knows how the prototype keeps its data. Crashes are real: a child process kills itself at the named point.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { DAY_MS, derived, Trash, TrashRefused } from "./trash.mjs";
import { addMarkedSession, byteOffsets, check, FLAGS, openCopy, print, scratch, voidSession } from "./world.mjs";
import { WorkIntelligenceStore } from "./world.mjs";

const openWorld = (world, options) => {
  world.store = new WorkIntelligenceStore(world.path);
  world.db = world.store.databaseHandle;
  world.trash = new Trash(world.store, world.trashPath, options);
  return world;
};
const closeWorld = (world) => {
  world.trash.close();
  world.store.close();
};

if (FLAGS.child) {
  const at = (point) => point === FLAGS.crash && process.kill(process.pid, "SIGKILL");
  const wrong = typeof FLAGS.wrong === "string" && FLAGS.wrong !== "" ? FLAGS.wrong : undefined;
  const world = openWorld({ path: FLAGS.path, trashPath: FLAGS.trash }, { at, wrong });
  world.trash[FLAGS.child](FLAGS.id);
  closeWorld(world);
  process.exit(0);
}

// ---- truth ----

const NOT_COMPARED = ["change_revisions", "session_deletion_audit", "trash_ledger"];
/** Every row of every table of records, without the positions the database gives a row when it is written. */
function dump(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map(({ name }) => name)
    .filter((name) => !/^(search_|related_work_|sqlite_)/.test(name) && !NOT_COMPARED.includes(name));
  const lines = [];
  for (const table of tables)
    for (const row of db.prepare(`SELECT * FROM "${table}"`).all()) {
      const { walk_seq, change_seq, ...rest } = row;
      void [walk_seq, change_seq];
      if (table === "projects") delete rest.updated_at;
      lines.push(`${table} ${JSON.stringify(rest)}`);
    }
  return lines.sort();
}
const difference = (left, right) => {
  const other = new Set(right);
  return left.filter((line) => !other.has(line));
};

// ---- the world: one Session that everything else refers to ----

const template = openCopy();
{
  const { store } = template;
  const early = store.addProject("Marked marked", join(template.directory, "workspace-marked"));
  template.earlier = join(scratch, "earlier.sqlite");
  store.databaseHandle.prepare("VACUUM INTO ?").run(template.earlier);
  void early;
  const marked = addMarkedSession(template, { rawBytes: 5_000 });
  const { root } = marked;
  const other = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "other",
    title: "Another Session",
    summary: "Stays.",
    changedFiles: ["src/other.ts"],
    verification: { status: "passed" },
  }).session.id;
  const db = store.databaseHandle;
  const known = {
    projectRoot: root,
    idempotencyKey: "from",
    kind: "gotcha",
    title: "From it",
    body: "Kept.",
    sessionId: marked.id,
  };
  const knowledge = store.recordKnowledge(known).knowledge;
  db.prepare("UPDATE knowledge SET last_confirmed_session_id = ?, last_confirmed_at = created_at WHERE id = ?").run(
    marked.id,
    knowledge.id,
  );
  db.prepare(
    "INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at) VALUES (?,?,?,?,?,?)",
  ).run("link", other, marked.id, "continues", "web", "2026-12-01T00:00:00.000Z");
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
  const section = { heading: "Page", content: "Kept.", sourceSessionIds: [marked.id] };
  store.saveKnowledgePage({ projectRoot: root, slug: "architecture", idempotencyKey: "page", sections: [section] });
  const cleanup = store.createOutstandingCleanupRequest({ projectId: marked.projectId, idempotencyKey: "cleanup" });
  const review = store.requestAgentReview({ projectRoot: root, idempotencyKey: "review" });
  store.syncSearchIndex();
  Object.assign(template, { marked, other, knowledge: knowledge.id });
  print(
    `世界：1 筆被刪的 Session，另有 1 筆關聯、1 則 Knowledge、1 個知識頁、整理請求（${cleanup.outcome}）、審核請求（${review.outcome}）`,
  );
}
voidSession(template.store, template.marked.id);
template.store.syncSearchIndex();
const before = dump(template.store.databaseHandle);
template.store.databaseHandle.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
template.store.close();

let count = 0;
const fresh = (options) => {
  const directory = join(scratch, `trash-${(count += 1)}`);
  mkdirSync(directory);
  const world = {
    path: join(directory, "main.sqlite"),
    trashPath: join(directory, "trash.sqlite"),
    id: template.marked.id,
  };
  copyFileSync(template.path, world.path);
  return openWorld(world, options);
};
const has = ({ db, id }) => db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(id) !== undefined;
const ledger = ({ db }) =>
  db
    .prepare("SELECT state FROM trash_ledger ORDER BY rowid")
    .all()
    .map(({ state }) => state)
    .join(",");
/** Bytes of the deleted text in the two files (the backup before the delete is not the prototype's; see the README). */
const bytesLeft = ({ path, trashPath }) =>
  [path, `${path}-wal`, trashPath, `${trashPath}-journal`].reduce((sum, file) => sum + byteOffsets(file).length, 0);

/** The promises, judged from outside. Returns the ones broken. */
function broken(world) {
  const found = [];
  const copies = world.trash.restorable().length;
  if (has(world) && copies > 0) found.push("主檔已有、垃圾桶又說可還原");
  if (copies > 1) found.push("同一筆有兩份可還原");
  if (!has(world) && copies === 0 && !ledger(world).split(",").includes("purged")) found.push("原文遺失");
  if (has(world)) {
    const now = dump(world.db);
    if (difference(before, now).length + difference(now, before).length > 0) found.push("主檔與刪除前不同");
  }
  if (ledger(world).endsWith("purged") && bytesLeft(world) > 0) found.push("說已清除，檔案裡還有字");
  if (copies === 1) {
    // What says it can be restored must be: on a copy, so that the world stays as it is.
    const [entry] = world.trash.restorable();
    const twin = { path: `${world.path}.twin`, trashPath: `${world.trashPath}.twin`, id: world.id };
    world.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    copyFileSync(world.path, twin.path);
    copyFileSync(world.trashPath, twin.trashPath);
    openWorld(twin);
    twin.trash.restore(entry);
    const now = dump(twin.db);
    const lost = [...difference(before, now), ...difference(now, before)];
    if (lost.length > 0) found.push(`還原後與刪除前不同：${lost[0].slice(0, 160)}`);
    closeWorld(twin);
  }
  return found;
}

// ---- 1. the plain round trip ----
{
  const world = fresh();
  const recorder = world.db.createSession();
  const entry = world.trash.delete(world.id);
  const after = dump(world.db);
  recorder.close();
  const gone = difference(before, after).map((line) => line.split(" ")[0]);
  print(`刪除改動了 ${gone.length} 列，分布在 ${new Set(gone).size} 張表：${[...new Set(gone)].join(", ")}`);
  check("刪除後：主檔沒有這筆，垃圾桶可還原一筆", !has(world) && world.trash.restorable().length === 1);
  const { skipped } = world.trash.restore(entry);
  const now = dump(world.db);
  check(
    "反悔後：每張表都和刪除前一樣（新的排序戳記除外）",
    difference(before, now).length + difference(now, before).length === 0,
    difference(before, now)[0]?.slice(0, 200),
  );
  check(
    "反悔後：沒有被略過的欄位，垃圾桶是空的",
    skipped.length === 0 && world.trash.trash.prepare("SELECT count(*) AS n FROM entries").get().n === 0,
  );
  check("反悔後：垃圾桶檔案裡沒有留下字串", byteOffsets(world.trashPath).length === 0);
  const health = world.db.prepare("PRAGMA foreign_key_check").all().length;
  check("反悔後：外鍵檢查沒有問題", health === 0);
  const unkeyed = world.db
    .prepare(
      "SELECT name FROM sqlite_master m WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' AND NOT EXISTS (SELECT 1 FROM pragma_table_info(m.name) WHERE pk > 0)",
    )
    .all()
    .map(({ name }) => name);
  check("每張存放紀錄的表都有主鍵（變更紀錄只涵蓋有主鍵的表）", unkeyed.every(derived), unkeyed.join(", "));
  closeWorld(world);
}

// ---- 2. crashes: right order everywhere, then each wrong order ----
function crash(operation, point, wrong) {
  let world = fresh();
  const target = operation === "delete" ? world.id : world.trash.delete(world.id);
  closeWorld(world);
  const flags = [`--child=${operation}`, `--path=${world.path}`, `--trash=${world.trashPath}`, `--id=${target}`];
  const child = spawnSync(
    process.execPath,
    ["--no-warnings", fileURLToPath(import.meta.url), ...flags, `--crash=${point}`, `--wrong=${wrong ?? ""}`],
    { encoding: "utf8" },
  );
  if (child.signal !== "SIGKILL") throw new Error(`Did not stop at "${point}": ${child.stderr}`);
  world = openWorld(world);
  const atOnce = broken(world);
  // Twice: a recovery must be a step that can be done again.
  const recovered = world.trash.recover() && world.trash.recover();
  const afterwards = broken(world);
  const state = `主檔${has(world) ? "有" : "沒有"}、帳本 ${ledger(world) || "無"}`;
  // Then the user does the same thing again, or finds it done.
  let again = "";
  if (!wrong) {
    if (operation === "delete" && has(world)) world.trash.delete(world.id);
    if (operation === "restore" && !has(world)) world.trash.restore(target);
    if (operation === "purge" && world.trash.restorable().length > 0) world.trash.purge(target);
    const good = { delete: !has(world), restore: has(world), purge: ledger(world) === "purged" }[operation];
    again = good && broken(world).length === 0 ? "" : "重做一次之後不對";
  }
  closeWorld(world);
  return { atOnce, afterwards, recovered, state, again };
}
const POINTS = [
  ["delete", "delete: entry saved, main not committed", "刪主檔前"],
  ["delete", "delete: main committed", "刪主檔後"],
  ["restore", "restore: rows back, main not committed", "寫回主檔前"],
  ["restore", "restore: main committed", "寫回主檔後"],
  ["purge", "purge: entry removed", "垃圾桶清掉後、主檔清理前"],
  ["purge", "purge: main scrubbed", "主檔清理後、記帳前"],
];
print("\n中斷點（正確順序）");
for (const [operation, point, words] of POINTS) {
  const { atOnce, afterwards, recovered, state, again } = crash(operation, point);
  const problems = [
    ...atOnce.filter((text) => text === "原文遺失" && operation !== "purge"),
    ...afterwards,
    again,
  ].filter(Boolean);
  check(
    `${operation}，${words}中斷：復原兩次、再做一次都對`,
    recovered && problems.length === 0,
    problems.join("；") || state,
  );
}
print("\n錯的順序（要變紅才算對）");
for (const [name, operation, point, wrong] of [
  ["先刪主檔、再寫垃圾桶", "delete", "delete: main committed", "main-first"],
  ["反悔時先清垃圾桶", "restore", "restore: entry removed first", "restore-trash-first"],
  ["清除時先記帳「已清除」", "purge", "purge: ledger says purged", "ledger-first"],
]) {
  const { atOnce, afterwards } = crash(operation, point, wrong);
  const found = [...new Set([...atOnce, ...afterwards])];
  check(`錯版：${name} → 紅`, found.length > 0, found.join("；"));
}

// ---- 3. two processes, two deletes, time, refusals ----
print("\n其他情境");
for (const wrong of [undefined, "recover-without-lock"]) {
  // A second process starts and recovers while a delete has saved its entry and not yet committed.
  let second;
  let ran;
  const world = fresh({
    at: (point) => {
      if (point !== "delete: entry saved, main not committed") return;
      second = openWorld({ path: world.path, trashPath: world.trashPath, id: world.id }, { wrong });
      second.db.exec("PRAGMA busy_timeout = 0");
      ran = second.trash.recover();
    },
  });
  world.trash.delete(world.id);
  const found = broken(world);
  if (wrong) check("錯版：復原時不拿主檔寫入鎖 → 紅", found.length > 0, found.join("；"));
  else check("刪除進行中，另一個程序啟動並復原：讓開，不動資料", ran === false && found.length === 0, found.join("；"));
  closeWorld(second);
  closeWorld(world);
}
for (const wrong of [undefined, "judge-by-session"]) {
  // Restored, stopped before the entry was removed, then deleted again: two entries, one of them old.
  const world = fresh({ wrong });
  const first = world.trash.delete(world.id);
  const entry = world.trash.trash.prepare("SELECT * FROM entries").get();
  world.trash.restore(first);
  world.trash.trash.prepare("INSERT INTO entries VALUES (?, ?, ?, ?, ?, ?)").run(...Object.values(entry));
  world.trash.delete(world.id);
  const { length } = world.trash.restorable();
  if (wrong) check("錯版：用「主檔沒有這筆」判斷能不能還原 → 紅", length > 1, `同一筆有 ${length} 份可還原`);
  else check("還原、中斷、又刪一次：只有最後那份可還原", length === 1);
  closeWorld(world);
}
for (const wrong of [undefined, "trash-without-secure-delete"]) {
  const world = fresh({ wrong });
  const id = world.trash.delete(world.id);
  const held = byteOffsets(world.trashPath).length;
  world.trash.purge(id);
  const left = bytesLeft(world);
  if (wrong) check("錯版：垃圾桶檔案不開 secure_delete → 紅", left > 0, `還有 ${left} 處`);
  else check("立即清除後：主檔、WAL、垃圾桶檔都找不到字串", held > 0 && left === 0, `清除前垃圾桶有 ${held} 處`);
  closeWorld(world);
}
{
  const world = fresh();
  const day = Date.parse("2026-11-01T00:00:00.000Z");
  world.trash.delete(world.id, new Date(day));
  const early = world.trash.expire(new Date(day + 30 * DAY_MS - 1));
  const due = world.trash.expire(new Date(day + 30 * DAY_MS));
  const again = world.trash.expire(new Date(day + 31 * DAY_MS));
  check("到期：第 30 天前 1 毫秒不清，滿 30 天清 1 筆，再跑一次 0 筆", early === 0 && due === 1 && again === 0);
  check("到期後：檔案裡找不到字串", bytesLeft(world) === 0 && ledger(world) === "purged");
  closeWorld(world);
}
{
  const world = fresh();
  const id = world.trash.delete(world.id);
  const reader = new WorkIntelligenceStore(world.path);
  reader.databaseHandle.exec("BEGIN");
  reader.databaseHandle.prepare("SELECT count(*) FROM projects").get();
  world.db.exec("PRAGMA busy_timeout = 0");
  let refused;
  try {
    world.trash.purge(id);
  } catch (error) {
    refused = error;
  }
  check("立即清除時有人在讀：不說已清除", refused !== undefined && ledger(world) === "kept", refused?.message);
  reader.databaseHandle.exec("COMMIT");
  reader.close();
  world.trash.recover();
  check("讀的人離開後再做一次：清乾淨", ledger(world) === "purged" && bytesLeft(world) === 0);
  closeWorld(world);
}
const refuses = (name, change) => {
  const world = fresh();
  const id = world.trash.delete(world.id);
  change(world);
  const then = dump(world.db);
  let refused;
  try {
    world.trash.restore(id);
  } catch (error) {
    if (!(error instanceof TrashRefused)) throw error;
    refused = error.message;
  }
  const same = JSON.stringify(dump(world.db)) === JSON.stringify(then);
  check(`${name}：拒絕，主檔不變，垃圾桶那份還在`, refused !== undefined && same && ledger(world) === "kept", refused);
  closeWorld(world);
};
refuses("反悔前專案已被永久刪除", ({ store }) => store.deleteProject(template.marked.projectId, "Marked marked"));
refuses("反悔前同一個識別鍵又寫入一筆", ({ store }) => {
  const done = store.finalizeSession({
    projectRoot: template.marked.root,
    idempotencyKey: "marked",
    title: "Written again",
    summary: "Again.",
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (done.outcome !== "finalized") throw new Error(done.outcome);
});
refuses("反悔前資料庫升級過", ({ db }) => {
  db.prepare(
    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (9999, 'synthetic', '2026-12-01T00:00:00.000Z')",
  ).run();
});
{
  // A Knowledge confirmed by another Session after the delete: the undo keeps the newer answer.
  const world = fresh();
  const id = world.trash.delete(world.id);
  world.db
    .prepare(
      "UPDATE knowledge SET last_confirmed_session_id = ?, last_confirmed_at = '2026-12-20T00:00:00.000Z' WHERE id = ?",
    )
    .run(template.other, template.knowledge);
  const { skipped } = world.trash.restore(id);
  const row = world.db
    .prepare("SELECT last_confirmed_session_id AS by FROM knowledge WHERE id = ?")
    .get(template.knowledge);
  check(
    "刪除後有人改過的欄位：不蓋掉，並回報略過",
    has(world) && row.by === template.other && skipped.length === 1,
    skipped.join(", "),
  );
  closeWorld(world);
}
for (const wrong of [undefined, "sweep-after-backup-restore"]) {
  // Deleted, then a whole backup from before the Session existed is restored: its ledger does not know the delete.
  const world = fresh({ wrong });
  world.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  const id = world.trash.delete(world.id);
  closeWorld(world);
  copyFileSync(template.earlier, world.path);
  openWorld(world, { wrong });
  world.db.prepare("UPDATE change_revisions SET database_id = 'restored'").run(); // as the product's restore does
  world.trash.recover();
  const kept = world.trash.restorable().includes(id);
  if (wrong) check("錯版：還原舊備份後，把帳本沒有的那份當殘留清掉 → 紅", !kept, "原文遺失");
  else {
    world.trash.recover();
    const { skipped } = world.trash.restore(id);
    const orphans = world.db.prepare("PRAGMA foreign_key_check").all().length;
    check(
      "還原舊備份後：垃圾桶那份還在，也還能反悔，另一端不在的列有回報",
      kept && has(world) && orphans === 0,
      skipped.join("、"),
    );
  }
  closeWorld(world);
}
for (const lastFirst of [true, false]) {
  // Two linked Sessions deleted; put back in the reverse order, or in the same order.
  const world = fresh();
  voidSession(world.store, template.other, "second");
  world.store.syncSearchIndex();
  const both = dump(world.db);
  const deleted = [world.trash.delete(world.id), world.trash.delete(template.other)];
  if (lastFirst) deleted.reverse();
  const skipped = deleted.flatMap((id) => world.trash.restore(id).skipped);
  const now = dump(world.db);
  const lost = difference(both, now).map((line) => line.split(" ")[0]);
  const words = skipped.join("、");
  if (lastFirst) check("互相關聯的兩筆都刪，後刪的先反悔：完全復原", lost.length === 0 && skipped.length === 0, words);
  else
    check(
      "同上，先刪的先反悔：兩筆都回來，回不來的部分每一項都有回報（限制）",
      has(world) && lost.length > 0 && lost.every((table) => words.includes(table)),
      words,
    );
  closeWorld(world);
}
