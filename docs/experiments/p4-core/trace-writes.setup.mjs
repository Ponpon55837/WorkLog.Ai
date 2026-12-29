// 每次寫到有版本的表的內容欄，就記下「表、動作、欄位、是產品的哪個函式」。
// 做法：在每條連線加 TEMP 觸發器（不動檔案本身），觸發器呼叫一個讀呼叫堆疊的函式。
import { appendFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { PROJECT_DATA_FIELDS } from "../../../packages/storage/src/project-data-fields.ts";

export const VERSIONED = [
  "sessions",
  "evidence",
  "session_links",
  "knowledge",
  "session_decisions",
  "knowledge_pages",
  "session_diagrams",
  "knowledge_candidates",
  "outstanding_items",
];
const COUNTED = new Set(["content", "state", "ref", "place"]);
const LATEST = 92;
const kindOf = (field) => (typeof field === "string" ? field : field.kind);
const originalPrepare = DatabaseSync.prototype.prepare;
const originalExec = DatabaseSync.prototype.exec;
const registered = new WeakSet();
const seen = new Set();

const PLUMBING =
  /sqlite-transaction|observation-stamp|prepared-statements|statement-cache|database-open|database-connection|table-triggers/;

/** 直接寫入的函式，和最外層的產品函式（進入點）。 */
function caller() {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 80;
  const frames = String(new Error("trace").stack).split("\n");
  Error.stackTraceLimit = limit;
  const product = frames.flatMap((line) => {
    const found = line.match(/at (?:async )?(?:new )?(?:(\S+) (?:\[as \S+\] )?\()?.*packages\/storage\/src\/([^:]+):/);
    return found?.[1] && !PLUMBING.test(found[2]) ? [`${found[2]}#${found[1]}`] : [];
  });
  return product.length === 0 ? "test" : [...new Set([product[0], product.at(-1)])].join(" < ");
}

function note(table, operation, columns) {
  const line = [table, operation, columns.replace(/^,/, ""), caller()].join("\t");
  if (seen.has(line)) return 0;
  seen.add(line);
  appendFileSync(process.env.P4_TRACE_FILE, `${line}\n`);
  return 0;
}

function triggersSql() {
  return VERSIONED.map((table) => {
    const columns = Object.entries(PROJECT_DATA_FIELDS[table])
      .filter(([, field]) => COUNTED.has(kindOf(field)))
      .map(([column]) => column);
    const changed = columns.map((c) => `CASE WHEN NEW.${c} IS NOT OLD.${c} THEN ',${c}' ELSE '' END`).join(" || ");
    const when = columns.map((c) => `NEW.${c} IS NOT OLD.${c}`).join(" OR ");
    return `CREATE TEMP TRIGGER p4_${table}_u AFTER UPDATE ON main.${table} WHEN ${when} BEGIN SELECT p4_note('${table}', 'UPDATE', ${changed}); END;
      CREATE TEMP TRIGGER p4_${table}_i AFTER INSERT ON main.${table} BEGIN SELECT p4_note('${table}', 'INSERT', ''); END;
      CREATE TEMP TRIGGER p4_${table}_d AFTER DELETE ON main.${table} BEGIN SELECT p4_note('${table}', 'DELETE', ''); END;`;
  }).join("\n");
}

function install(db) {
  const one = (sql) => originalPrepare.call(db, sql).get();
  if (one("SELECT 1 AS found FROM temp.sqlite_schema WHERE name = 'p4_sessions_u'")) return;
  if (!one("SELECT 1 AS found FROM main.sqlite_schema WHERE name = 'schema_migrations'")) return;
  if (!one("SELECT 1 AS found FROM main.pragma_table_info('outstanding_items') WHERE name = 'retired_at'")) return;
  if (one("SELECT MAX(version) AS v FROM schema_migrations").v !== LATEST) return;
  if (!registered.has(db)) db.function("p4_note", { deterministic: false }, note);
  registered.add(db);
  originalExec.call(db, triggersSql());
}

/** 測試把檔案退回舊結構時，先拿掉觸發器。 */
DatabaseSync.prototype.exec = function (sql) {
  if (registered.has(this) && /\b(ALTER|DROP)\b/i.test(sql))
    for (const table of VERSIONED)
      for (const kind of ["u", "i", "d"])
        originalExec.call(this, `DROP TRIGGER IF EXISTS temp.p4_${table}_${kind}`);
  return originalExec.call(this, sql);
};

DatabaseSync.prototype.prepare = function (sql, ...rest) {
  if (/\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)) {
    try {
      install(this);
    } catch {
      // 唯讀或正在關閉的連線不會寫，不記。
    }
  }
  return originalPrepare.call(this, sql, ...rest);
};
