// D: how large the separate file gets. S tier (5,000 Sessions), 1%, 10% and 50% deleted, in a seeded random order.
// The product's own delete runs unchanged; only the full backup it takes first is pointed at a small file, or 2,500
// deletes would copy the 90 MiB file 2,500 times. Truth for the estimates: the file itself, after the deletes.
import { statSync } from "node:fs";
import { join } from "node:path";
import { baseDatabase, check, DatabaseSync, FLAGS, measure, mib, openCopy, print } from "./world.mjs";
import { Trash } from "./trash.mjs";

/** Mulberry32: the same order and the same days on every run. */
let state = Number(FLAGS.seed ?? 40);
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};
const kib = (bytes) => (bytes / 1024).toFixed(1);

const PERCENTS = [1, 10, 50].filter((percent) => percent <= Number(FLAGS.most ?? 50));
const { file, sessions } = await baseDatabase("S");
const world = openCopy(file);
const { store } = world;
const db = store.databaseHandle;
const small = new DatabaseSync(join(world.directory, "small.sqlite"));
small.exec("CREATE TABLE empty (id INTEGER PRIMARY KEY)");
store.sessionDeletionService.databasePath = small.location();
db.exec("PRAGMA synchronous = OFF"); // thousands of commits; what is measured is size
const path = join(world.directory, "trash.sqlite");
const trash = new Trash(store, path, { scrub: false });
trash.trash.exec("PRAGMA synchronous = OFF");
const ids = db
  .prepare("SELECT id FROM sessions ORDER BY id")
  .all()
  .map(({ id }) => ({ id, order: random() }));
ids.sort((left, right) => left.order - right.order);

const mainBytes = statSync(file).size;
print(`主檔 ${mib(mainBytes)} MiB，${sessions} 筆，每筆平均占主檔 ${kib(mainBytes / sessions)} KiB`);
print("| 刪除 | 筆數 | 垃圾桶檔 MiB | 每筆 KiB | 占主檔 | 主檔全文加起來 MiB（獨立計算） |");
print("| --- | --- | --- | --- | --- | --- |");
const sizes = {};
let done = 0;
let refused = 0;
// The rows' own text, added up from the tables before the delete: knows nothing of entries.
const tables = db
  .prepare(
    "SELECT DISTINCT m.name FROM sqlite_master m, pragma_foreign_key_list(m.name) f WHERE m.type = 'table' AND f.\"table\" = 'sessions' AND f.on_delete = 'CASCADE'",
  )
  .all()
  .map(({ name }) => name);
const childColumn = new Map(
  tables.map((name) => [
    name,
    db
      .prepare(
        "SELECT \"from\" AS name FROM pragma_foreign_key_list(?) WHERE \"table\" = 'sessions' AND on_delete = 'CASCADE' AND \"to\" = 'id'",
      )
      .get(name)?.name,
  ]),
);
const length = (table, column) => {
  const names = db.prepare("SELECT name FROM pragma_table_info(?)").all(table);
  const sum = names.map(({ name }) => `ifnull(length(CAST("${name}" AS BLOB)), 0)`).join(" + ");
  return db.prepare(`SELECT ifnull(sum(${sum}), 0) AS n FROM "${table}" WHERE "${column}" = ?`);
};
const lengths = [["sessions", "id"], ...[...childColumn].filter(([, column]) => column)].map(([t, c]) => length(t, c));
let text = 0;
const work = measure(() => {
  for (const percent of PERCENTS) {
    for (const target = (sessions * percent) / 100; done < target;) {
      const { id } = ids.pop();
      const own = lengths.reduce((sum, statement) => sum + statement.get(id).n, 0);
      db.prepare("UPDATE sessions SET voided_at = '2026-12-01T00:00:00.000Z' WHERE id = ? AND voided_at IS NULL").run(
        id,
      );
      try {
        trash.delete(id);
      } catch (error) {
        if (error.code !== "session_cited_by_pending_cleanup") throw error;
        refused += 1;
        continue;
      }
      text += own;
      done += 1;
    }
    const { size } = statSync(path);
    sizes[percent] = size;
    print(
      `| ${percent}% | ${done} | ${mib(size)} | ${kib(size / done)} | ${((size / mainBytes) * 100).toFixed(1)}% | ${mib(text)} |`,
    );
  }
});
print(`（${refused} 筆因為被待審的整理提案引用而不能刪，換下一筆；全部 ${(work.ms / 1000).toFixed(0)} 秒）`);
const entries = trash.trash
  .prepare("SELECT length(CAST(undo_json AS BLOB)) AS n FROM entries ORDER BY n")
  .all()
  .map(({ n }) => n);
const at = (share) => entries[Math.min(entries.length - 1, Math.floor(entries.length * share))];
print(`每筆 KiB：中位 ${kib(at(0.5))}、95 百分位 ${kib(at(0.95))}、最大 ${kib(at(1))}`);
check("垃圾桶檔不小於被刪列的文字總量（沒有漏存）", sizes[50] >= text, `${mib(sizes[50])} ≥ ${mib(text)} MiB`);
const guess = (sizes[1] / (sessions / 100)) * (sessions / 2);
check(
  "用 1% 的每筆平均推 50%，誤差在 10% 內",
  Math.abs(guess / sizes[50] - 1) < 0.1,
  `推 ${mib(guess)}，實際 ${mib(sizes[50])} MiB`,
);
const byMain = (mainBytes / sessions) * (sessions / 2);
check("錯版：用「主檔大小 ÷ 筆數」推 → 紅", Math.abs(byMain / sizes[50] - 1) >= 0.1, `推 ${mib(byMain)} MiB`);

// ---- 30 days or 90 days ----
const each = sizes[50] / done;
const perByte = sizes[50] / entries.reduce((sum, bytes) => sum + bytes, 0); // pages are not full
print("\n| 合成刪除速率 | 30 天公式 MiB | 30 天模擬最高 | 90 天公式 MiB | 90 天模擬最高 |");
print("| --- | --- | --- | --- | --- |");
const steady = [];
for (const [name, rate] of [
  ["每週 1 筆", 1 / 7],
  ["每天 1 筆", 1],
  ["每天 10 筆", 10],
  ["每天 100 筆", 100],
]) {
  const cells = [30, 90].flatMap((days) => {
    // 3 years of days; each day's count is a sum of coin flips with the right mean, each size drawn from the real entries.
    const day = Array.from({ length: 1095 }, () => {
      let bytes = 0;
      const flips = Math.max(10, rate * 10);
      for (let flip = 0; flip < flips; flip += 1)
        if (random() < rate / flips) bytes += perByte * entries[Math.floor(random() * entries.length)];
      return bytes;
    });
    let held = 0;
    let most = 0;
    let sum = 0;
    day.forEach((bytes, index) => {
      held += bytes - (day[index - days] ?? 0);
      most = Math.max(most, held);
      if (index >= days) sum += held;
    });
    const formula = rate * days * each;
    if (rate >= 10) steady.push(sum / (1095 - days) / formula);
    return [mib(formula), mib(most)];
  });
  print(`| ${name} | ${cells.join(" | ")} |`);
}
check(
  "公式「速率 × 天數 × 每筆」和模擬的平均相差 5% 內（每天 10 筆以上）",
  steady.every((ratio) => Math.abs(ratio - 1) < 0.05),
  steady.map((ratio) => ratio.toFixed(2)).join("、"),
);
print(`對照：現在每刪一筆就留一份整庫備份，最多 3 份 = ${mib(3 * mainBytes)} MiB`);

// ---- after everything expired ----
const before = statSync(path).size;
const clear = measure(() => trash.trash.exec("DELETE FROM entries"));
const kept = statSync(path).size;
const shrink = measure(() => trash.trash.exec("VACUUM"));
print(
  `全部到期清掉：刪除寫 ${mib(clear.written)} MiB，檔案還是 ${mib(kept)} MiB（空白頁）；VACUUM 之後 ${kib(statSync(path).size)} KiB，寫 ${mib(shrink.written)} MiB`,
);
check("清掉內容不會自己縮小檔案", kept === before);
