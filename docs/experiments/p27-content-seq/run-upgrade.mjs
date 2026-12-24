// A.4: from schema 46 and schema 76 to the copy with the column, beside the same upgrade by the product as it is: time,
// size, what the old rows hold, what a second opening writes, and whether a rewrite by an upgrade moves the stamp.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { copyOf, load } from "./copy.mjs";
import { check, finish, table } from "./report.mjs";
import { buildScale, sessionId } from "./scale.mjs";

const scratch = mkdtempSync(join(tmpdir(), "p27-content-seq-upgrade-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const [base, column] = [await load("base"), await load("column")];
const fixtures = join(copyOf("base"), "tests/fixtures");
let folders = 0;
const folder = () => {
  const path = join(scratch, String((folders += 1)));
  mkdirSync(path);
  return path;
};
const NEW = ["content_seq", "read_revision"];

/** The schema-46 fixture with copies of its first Session, written under that schema's own triggers. */
function grown46(rows) {
  const path = join(folder(), "work.db");
  copyFileSync(join(fixtures, "upgrade/schema-46.sqlite"), path);
  const db = new DatabaseSync(path);
  db.exec("PRAGMA synchronous = OFF; BEGIN");
  const names = db
    .prepare("SELECT name FROM pragma_table_info('sessions')")
    .all()
    .map(({ name }) => name);
  const kept = names.filter((name) => !["id", "idempotency_key"].includes(name)).join(", ");
  const copy = db.prepare(
    `INSERT INTO sessions (id, idempotency_key, ${kept}) SELECT ?, ?, ${kept} FROM sessions ORDER BY id LIMIT 1`,
  );
  for (let row = 0; row < rows; row += 1) copy.run(sessionId(row), `copy-${row}`);
  db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return path;
}

function grown76(rows) {
  const path = join(folder(), "work.db");
  buildScale(base, path, rows).store.close();
  return path;
}

const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const versionOf = (db) => db.prepare("SELECT MAX(version) AS n FROM schema_migrations").get().n;
const revisionOf = (db) => db.prepare("SELECT data_revision AS n FROM change_revisions").get().n;

/** Every row of the two tables without the new columns, so both upgrades can be held against each other. */
function rowsOf(db) {
  const hash = createHash("sha256");
  let count = 0;
  for (const name of ["sessions", "report_synthesis_requests"]) {
    const columns = db
      .prepare("SELECT name FROM pragma_table_info(?)")
      .all(name)
      .map((each) => each.name);
    const kept = columns.filter((each) => !NEW.includes(each)).join(", ");
    for (const row of db.prepare(`SELECT ${kept} FROM ${name} ORDER BY id`).iterate()) {
      hash.update(JSON.stringify(row));
      count += 1;
    }
  }
  return { count, digest: hash.digest("hex") };
}

function upgrade(product, source) {
  const path = join(folder(), "work.db");
  copyFileSync(source, path);
  const open = () => {
    const started = performance.now();
    const store = new product.WorkIntelligenceStore(path, { backup: { directory: join(path, "../backups") } });
    return { store, milliseconds: performance.now() - started };
  };
  const first = open();
  const { db } = first.store;
  const seen = {
    version: versionOf(db),
    revision: revisionOf(db),
    rows: rowsOf(db),
    stamps:
      product === column
        ? db
            .prepare("SELECT content_seq AS n FROM sessions GROUP BY 1")
            .all()
            .map(({ n }) => n)
        : [],
    reads:
      product === column ? db.prepare("SELECT COUNT(read_revision) AS n FROM report_synthesis_requests").get().n : 0,
  };
  first.store.close();
  const before = digest(path);
  const second = open();
  second.store.close();
  return {
    ...seen,
    milliseconds: first.milliseconds,
    reopened: second.milliseconds,
    untouched: digest(path) === before,
    bytes: statSync(path).size,
    path,
  };
}

const SOURCES = {
  "schema 46，產品的升級樣本": join(fixtures, "upgrade/schema-46.sqlite"),
  "schema 46，時間要重拼的樣本": join(fixtures, "time-hashes/schema-46.sqlite"),
  "schema 46，1 萬筆": grown46(10_000),
  "schema 76，1 萬筆": grown76(10_000),
  "schema 76，10 萬筆": grown76(100_000),
};
const rows = [];
for (const [name, source] of Object.entries(SOURCES)) {
  // The file's pages are read once first, so neither upgrade pays for a cold file.
  digest(source);
  const [now, next] = [upgrade(base, source), upgrade(column, source)];
  rows.push([
    name,
    next.rows.count,
    `${now.milliseconds.toFixed(0)} → ${next.milliseconds.toFixed(0)}`,
    `${now.reopened.toFixed(0)} → ${next.reopened.toFixed(0)}`,
    `${statSync(source).size} → ${now.bytes} → ${next.bytes}`,
    next.stamps.join(" "),
  ]);
  check(`${name}：到 schema ${next.version}`, now.version === 76 && next.version === 77);
  check(`${name}：舊列的 content_seq 都是 0，read_revision 都不知道`, next.stamps.join() === "0" && next.reads === 0);
  check(`${name}：計數器和現況的升級一樣`, now.revision === next.revision, String(next.revision));
  check(`${name}：兩張表的舊欄位和現況的升級一樣`, now.rows.digest === next.rows.digest);
  check(`${name}：再開一次，資料庫檔一個位元組都沒變`, next.untouched);
}
console.log("");
table(["來源", "列", "升級毫秒 現況 → 欄位版", "再開毫秒", "位元組 來源 → 現況 → 欄位版", "舊列的 content_seq"], rows);

// After schema 77, a rewrite that is not a business write goes through the same trigger.
{
  const { path } = upgrade(column, SOURCES["schema 76，1 萬筆"]);
  const open = () => new column.WorkIntelligenceStore(path, { backup: { directory: join(path, "../backups") } });
  const moved = (db, since) => db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE content_seq > ?").get(since).n;
  let store = open();
  // A hand-made spelling of the same instant, written while the instant triggers were missing.
  store.db.exec(`DROP TRIGGER trg_instant_sessions_update;
    UPDATE sessions SET started_at = replace(started_at, 'Z', '+00:00') WHERE id = '${sessionId(5)}'`);
  let since = revisionOf(store.db);
  store.close();
  store = open();
  const { started_at: spelled } = store.db.prepare("SELECT started_at FROM sessions WHERE id = ?").get(sessionId(5));
  check("觸發器被人手動拿掉、時間重拼一次", spelled.endsWith("Z"), spelled);
  // The respelling drops the table's other triggers first and puts them back (`beforeStoredTimes`).
  check("重拼同一瞬間的寫法不推動 content_seq", moved(store.db, since) === 0 && revisionOf(store.db) === since);
  // What a later migration would do, wrong and right.
  const rewrite = "UPDATE sessions SET summary = summary || ' '";
  const statement = (name) => store.db.prepare("SELECT sql FROM sqlite_schema WHERE name = ?").get(name).sql;
  since = revisionOf(store.db);
  store.db.exec(`BEGIN; ${rewrite}`);
  check("錯版變紅「升級直接改寫內容欄」", moved(store.db, since) > 0, `${moved(store.db, since)} 列被推動`);
  store.db.exec("ROLLBACK");
  const update = statement("trg_queue_sessions_update");
  store.db.exec(`BEGIN; DROP TRIGGER trg_queue_sessions_update; ${rewrite}; ${update}`);
  check("升級先拿掉戳記 trigger、改寫、再裝回：不推動", moved(store.db, since) === 0);
  store.db.exec("ROLLBACK");
  store.close();
}
// A column a later migration adds must be given a class. Migration 77 reads the table of today, so on an older database it
// then finds a class whose column is not there yet: the patch lacks a copy of the table frozen for migration 77.
{
  const { SESSION_COLUMN_CLASSES } = await load("column", "session-content-columns.js");
  SESSION_COLUMN_CLASSES.mood = "value";
  let said = "升級成功";
  try {
    upgrade(column, SOURCES["schema 46，產品的升級樣本"]);
  } catch (error) {
    let first = error;
    while (first.cause) first = first.cause;
    said = first.message;
  }
  delete SESSION_COLUMN_CLASSES.mood;
  check("已知缺口：以後的 migration 加欄位並分類之後，舊資料庫升級到 77 會失敗", said.includes("mood"), said);
}
finish();
