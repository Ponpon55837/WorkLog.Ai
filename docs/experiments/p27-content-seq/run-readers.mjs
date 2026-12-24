// Who reads the two tables that get a column, from the starting commit by git grep, and whether the new columns leave the
// database: every read below is taken from the copy with the columns and searched for their names.
// Usage: node --no-warnings run-readers.mjs
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { copyOf, load, START } from "./copy.mjs";
import { must, Machine, tick } from "./machine.mjs";
import { check, finish, table } from "./report.mjs";

const grep = (pattern, ...paths) => {
  const args = [
    "-C",
    fileURLToPath(new globalThis.URL("../../..", import.meta.url)),
    "grep",
    "-nE",
    pattern,
    START,
    "--",
    ...paths,
  ];
  const lines = execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 })
    .trim()
    .split("\n");
  return lines.map((line) => line.slice(START.length + 1)).filter((line) => !/\.test\./.test(line));
};
const SOURCES = ["packages/storage/src", "packages/core/src", "apps/server/src", "apps/mcp/src", "scripts"];
const files = (lines) => {
  const counts = new Map();
  for (const line of lines) counts.set(line.split(":")[0], (counts.get(line.split(":")[0]) ?? 0) + 1);
  return [...counts].map(([file, count]) => [file, count]);
};
console.log("## 名字出現在 SQL 位置的檔案（FROM、JOIN、INTO、UPDATE、throughIndex、byIdList）\n");
for (const [name, alias] of [
  ["sessions", "s|sessions|x|cited"],
  ["report_synthesis_requests", "r"],
]) {
  const sql = grep(`(FROM|JOIN|INTO|UPDATE) ${name}\\b|idx_${name}_|sqlite_autoindex_${name}_`, ...SOURCES);
  console.log(`### ${name}：${files(sql).length} 檔 ${sql.length} 行\n`);
  table(["檔案", "行數"], files(sql));
  // `r` is also the alias of other request tables, whose services are not these two.
  const star = grep(`SELECT (\\*|(${alias})\\.\\*)`, ...SOURCES).filter((line) =>
    name === "sessions"
      ? /FROM (\$\{[^}]*)?sessions\b|[ (]s\.\*/.test(line)
      : /[ (]r\.\*/.test(line) && /^[^:]*\/(report-synthesis|attention)/.test(line),
  );
  console.log(`整列讀（SELECT *）：${star.length} 處`);
  for (const line of star) console.log(`- ${line.replace(/\s+/g, " ").slice(0, 150)}`);
  console.log("");
}

console.log("## 會不會流出去\n");
const NAMES = /content_?seq|read_?revision/i;
const m = new Machine({ storage: await load("column") }).addProject();
const id = m.session({ files: ["src/a.ts"], items: ["One"], decisions: ["Fictional."] });
m.session();
m.writePage([id]);
tick();
const { request } = must(
  m.store.createReportSynthesisRequest({ period: "day", date: "2030-01-01", timeZone: "UTC", projectId: m.projectId }),
  "report_synthesis_request",
);
const context = m.store.getReportSynthesisContext({ requestId: request.id });
const claimed = m.db
  .prepare("SELECT read_revision, typeof(read_revision) AS type FROM report_synthesis_requests")
  .get();
check("讀取點真的寫進了請求", claimed.type === "integer", String(claimed.read_revision));
const reads = {
  匯出檔: () => m.file(),
  "記錄清單（API）": () => m.store.listSessionsPage({ projectId: m.projectId, page: 1, pageSize: 20 }),
  "記錄內容（API）": () => m.store.getSessionDetail(id),
  "記錄清單（MCP）": () => m.store.listSessionsForAgent({ projectRoot: m.root }),
  "記錄內容（MCP）": () => m.store.getSessionDetailForAgent({ sessionId: id }),
  "報告請求（API）": () => m.store.listReportSynthesisRequests({ projectId: m.projectId }),
  "報告內容（MCP）": () => context,
  "知識頁（MCP）": () => m.readPage(),
  注意清單: () => m.attention(),
};
for (const [name, read] of Object.entries(reads)) {
  const text = JSON.stringify(read());
  check(`${name}：沒有新欄位的名字`, text.length > 20 && !NAMES.test(text), `${text.length} 字元`);
}
const raw = JSON.stringify(m.db.prepare("SELECT r.* FROM report_synthesis_requests r").all());
check("錯版變紅「把整列直接回傳」", NAMES.test(raw));
const { PROJECT_DATA_EXPORT_COLUMNS: exported } = await import(`${copyOf("column")}/packages/core/dist/index.js`);
check(
  "匯出欄位清單沒有新欄位",
  ![...exported.sessions, ...exported.report_synthesis_requests].some((name) => NAMES.test(name)),
);
m.close();
finish();
