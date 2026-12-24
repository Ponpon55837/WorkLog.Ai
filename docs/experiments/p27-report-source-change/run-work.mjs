// What each rule costs, counted by SQLite itself: VM steps, rows and value bytes read for 2, 201 and 10,000 cited sources,
// what the report has to keep, and what the prototype's stamp adds to one write. Time is printed apart and never judged.
import { Buffer } from "node:buffer";
import { performance } from "node:perf_hooks";
import { check, finish, table } from "./report.mjs";
import { CONTENT_COLUMNS, SQL, createContentStamp, valuesSql } from "./rules.mjs";
import { World } from "./world.mjs";

const SOURCES = [2, 201, 10_000];
const SMALL = 10_000;
const LARGE = 20_000;

const world = new World().run([["A", -800, "create", "s1"]]);
const { db } = world.computer("A");
const id = world.id("s1");
const assigned = ["id", "walk_seq", "change_seq", "receipt_revision", "idempotency_key"];
const copied = db
  .prepare("SELECT name FROM pragma_table_info('sessions')")
  .all()
  .map(({ name }) => name);
const kept = copied.filter((name) => !assigned.includes(name)).join(", ");
/** Copies of one finalized Session, so every row is as wide as a short real one. */
const grow = (from, to) => {
  db.exec("BEGIN");
  const copy = db.prepare(
    `INSERT INTO sessions (id, idempotency_key, ${kept}) SELECT ?, ?, ${kept} FROM sessions WHERE id = ?`,
  );
  for (let row = from; row < to; row += 1) copy.run(name(row), `copy-${row}`, id);
  db.exec("COMMIT");
};
const name = (row) => `00000000-0000-4000-8000-${String(row).padStart(12, "0")}`;
const cited = (count) => JSON.stringify(Array.from({ length: count }, (_, index) => name(index)));

/** One execution: SQLite's own step count, the rows, and the bytes of the values the rule compares. */
function measure(sql, ...values) {
  const statement = db.prepare(sql);
  const started = performance.now();
  const rows = statement.all(...values);
  const milliseconds = performance.now() - started;
  const bytes = rows.reduce(
    (sum, { value }) => sum + (typeof value === "number" ? 8 : Buffer.byteLength(value ?? "")),
    0,
  );
  return { steps: statement.stat("vmStep"), rows: rows.length, bytes, milliseconds };
}

const RULES = {
  "1 t(s) ≥ T": SQL.time,
  "2a receipt_revision(s) > R": SQL.receipt,
  "2b change_seq(s) > R": SQL.rowStamp,
  "2c content_seq(s) > R": SQL.contentStamp,
  "3 h(s) ≠ h₀(s)": SQL.content,
  // The prototype keeps its stamp in a table of its own; a column of `sessions` reads as `change_seq` does.
};
const NO_INDEX = valuesSql("s.change_seq").replace("ON s.id =", "ON +s.id =");

grow(0, SMALL);
const small = Object.fromEntries(Object.entries(RULES).map(([rule, sql]) => [rule, measure(sql, cited(201))]));
const smallWrong = measure(NO_INDEX, cited(201));
grow(SMALL, LARGE);
const measured = Object.entries(RULES).map(([rule, sql]) => [rule, SOURCES.map((count) => measure(sql, cited(count)))]);
const wrong = measure(NO_INDEX, cited(201));

console.log(`來源 ${SOURCES.join("、")} 筆，資料庫 ${LARGE} 筆 Session\n`);
table(
  ["規則", ...SOURCES.map((count) => `${count}：VM 步數／列／位元組`)],
  measured.map(([rule, each]) => [rule, ...each.map(({ steps, rows, bytes }) => `${steps}／${rows}／${bytes}`)]),
);
for (const [rule, each] of measured) {
  const [two, some, many] = each;
  const perSource = (many.steps - two.steps) / (SOURCES[2] - SOURCES[0]);
  const predicted = two.steps + perSource * (SOURCES[1] - SOURCES[0]);
  check(
    `${rule}：步數與來源數成正比`,
    Math.abs(some.steps - predicted) <= SOURCES[1],
    `每筆 ${perSource.toFixed(1)} 步`,
  );
  check(`${rule}：資料庫變大一倍，步數不變`, small[rule].steps === some.steps, `${small[rule].steps} → ${some.steps}`);
}
check("錯版變紅「不走主鍵」", smallWrong.steps !== wrong.steps, `201 筆來源 ${smallWrong.steps} → ${wrong.steps} 步`);

const time = "2026-09-16T12:00:00.000Z";
const kinds = {
  "一個整數 R": () => 8,
  "每來源的時間 t₀": (n) => perSourceBytes(n, time),
  "每來源的指紋 h₀": (n) => perSourceBytes(n, "f".repeat(64)),
};
function perSourceBytes(count, value) {
  return Buffer.byteLength(
    JSON.stringify(Object.fromEntries(Array.from({ length: count }, (_, row) => [name(row), value]))),
  );
}
console.log("\n每份報告要多存的位元組\n");
table(
  ["存什麼", ...SOURCES],
  Object.entries(kinds).map(([kind, size]) => [kind, ...SOURCES.map(size)]),
);

const dropStamp = () => db.exec("DROP TRIGGER p27_content_insert; DROP TRIGGER p27_content_update;");
const WRITES = {
  改摘要: () => db.prepare("UPDATE sessions SET summary = summary || '.' WHERE id = ?"),
  "只動 updated_at": () => db.prepare("UPDATE sessions SET updated_at = updated_at || '' WHERE id = ?"),
  摘要寫回同值: () => db.prepare("UPDATE sessions SET summary = summary WHERE id = ?"),
};
const writeSteps = () =>
  Object.fromEntries(
    Object.entries(WRITES).map(([write, prepare]) => {
      const statement = prepare();
      statement.run(name(0));
      return [write, statement.stat("vmStep")];
    }),
  );
writeSteps();
const withStamp = writeSteps();
dropStamp();
const without = writeSteps();
createContentStamp(db);
console.log("戳記讓一次寫入多做的 VM 步數（原型的另一張表；做成欄位要在實作時重量）\n");
table(
  ["寫入", "沒有戳記", "有戳記", "多出"],
  Object.keys(WRITES).map((write) => [write, without[write], withStamp[write], withStamp[write] - without[write]]),
);
check(
  "不相干的寫入只多欄位比較",
  withStamp["只動 updated_at"] - without["只動 updated_at"] <= 4 * CONTENT_COLUMNS.length,
);
check(
  "改內容才多寫戳記",
  withStamp["改摘要"] - without["改摘要"] > withStamp["摘要寫回同值"] - without["摘要寫回同值"],
);

console.log("\n時間（毫秒，單次、未預熱，僅供參考）\n");
table(
  ["規則", ...SOURCES],
  measured.map(([rule, each]) => [rule, ...each.map((one) => one.milliseconds.toFixed(2))]),
);
world.close();
finish();
