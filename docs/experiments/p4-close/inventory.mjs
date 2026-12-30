/*
 * Writes inventory.md from the source: every statement that writes exported data and what bounds it (#735), and what each
 * schema version has for triggers and what its migration does to `sessions` and to rows that others hang on (#736).
 *   pnpm build && node docs/experiments/p4-close/inventory.mjs [--check]
 * --check writes nothing and fails when the file is not what the source gives. Commit after a change of either.
 */
import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { format, resolveConfig } from "prettier";
import { migrationInventory } from "./inventory/migrations.mjs";
import { removeWorkspaces } from "./inventory/shared.mjs";
import { writeInventory } from "./inventory/writes.mjs";

const FILE = fileURLToPath(new URL("inventory.md", import.meta.url));
const code = (text) => `\`${text}\``;
const list = (names, empty = "—") => (names.length ? names.map(code).join("、") : empty);
const number = (value) => value.toLocaleString("en-US");
const table = (head, rows) =>
  [head, head.map(() => "---"), ...rows]
    .map((cells) => `| ${cells.map((cell) => String(cell).replaceAll("|", "\\|")).join(" | ")} |`)
    .join("\n");

/** How each statement stays within the limits, in the order the tables give them. */
const CONCLUSIONS = {
  checked: [
    "寫入時檢查",
    "同一交易內量整列，超過就拒絕，什麼都不寫。這些是會接著舊內容變長，或由伺服器組成長清單的寫入。",
  ],
  "one request": ["一次請求的內容", "存的是一次請求帶來的值，或下表寫明上限的伺服器內容。"],
  fixed: ["固定內容", "只寫固定句子或時間，或只把已存的值縮短。"],
  import: ["匯入", "值來自檔案，檔案的每一列在寫入前已用同一組上限檢查。"],
  upgrade: ["升級與維護", "只改寫已存的值，不接受新內容；升級前就過大的值，匯出時會列出。"],
  derived: ["衍生資料", "可重建，不匯出。"],
  short: ["沒有長文字", "只寫編號、時間、數字、狀態或固定內容。"],
};

function writesText({ requestLimit, valueLimit, rows }) {
  const groups = Object.groupBy(rows, ({ conclusion }) => conclusion);
  const open = rows.filter(
    ({ why }) => typeof why === "object" && Object.values(why).some((text) => text.startsWith("沒有上限")),
  );
  // One line for each statement: a table with cells this long is mostly padding.
  const line = ({ statement, verb, table: name, texts, checkedIn, entries, why, conclusion }) => {
    const written = `- ${code(statement)}：${verb === "insert" ? "新增" : "更新"} ${code(name)}`;
    if (!["checked", "one request", "fixed"].includes(conclusion)) return written;
    const said =
      typeof why === "string"
        ? why
        : Object.entries(why ?? {})
            .map(([column, text]) => `${code(column)} — ${text}`)
            .join("；");
    const by = checkedIn.length ? `檢查於 ${list(checkedIn)}` : `由 ${list(entries)} 呼叫`;
    return `${written} 的 ${list(texts)}；${by}${said ? `。${said}` : ""}`;
  };
  return [
    "## #735 會寫入匯出資料的語句",
    `從 \`packages/storage/src\` 的每一句 SQL 找出寫入匯出資料表的 ${rows.length} 句。單一值的上限是 ${number(valueLimit)} 字元；REST 與 MCP 的一次請求整包最多 ${number(requestLimit)} 位元組，所以只存一次請求內容的寫入不會超過，會超過的只有「接著舊內容變長」和「伺服器自己組成」的值。`,
    table(
      ["結論", "句數", "為什麼不會超過"],
      Object.entries(CONCLUSIONS).map(([key, [name, why]]) => [name, groups[key]?.length ?? 0, why]),
    ),
    `**還沒有上限的：${open.length} 句。** ${open.map(({ statement, table: name }) => `${code(statement)}（${code(name)}）`).join("、")}`,
    ...Object.entries(CONCLUSIONS).flatMap(([key, [name]]) => [
      `### ${name}`,
      (groups[key] ?? []).map(line).join("\n"),
    ]),
  ];
}

function migrationsText(rows) {
  const writes = rows.filter((row) => row.writesSessions.length || row.canWriteSessions);
  const later = rows.filter((row) => row.writesNamedLater && !writes.includes(row));
  const says = (row) =>
    [
      row.writesSessions.length ? `執行時寫入（${row.writesSessions.join("、")}）` : "",
      row.canWriteSessions ? "原始碼有寫入語句" : "",
    ]
      .filter(Boolean)
      .join("；");
  return [
    "## #736 每個 schema 版本的觸發器與遷移",
    `${rows.length} 個版本，最新是 ${rows.at(-1).version}。每支遷移都在空資料庫上執行，由 SQLite 的 authorizer 回報寫了哪些表、由哪個觸發器寫；空資料庫走不到的語句，另外從原始碼讀出。`,
    "### 會寫入 `sessions` 的遷移",
    table(
      ["版本", "依據", "連帶啟動的觸發器 → 它寫的表"],
      writes.map((row) => [row.version, says(row), list(row.setsOff)]),
    ),
    `另有 ${later.length} 支遷移的原始碼含有「資料表名稱由程式帶入」的更新或刪除語句（多半是用來產生觸發器），在空資料庫上沒有寫到 \`sessions\`：${later.map(({ version }) => version).join("、")}。其中 57 會把不是標準寫法的時間改寫成標準寫法，包括 \`sessions\` 的時間。`,
    "### 靠連鎖刪除的遷移",
    "刪除或重建的資料表，當時有其他表用 `ON DELETE CASCADE` 指著它。",
    table(
      ["版本", "刪除的表", "跟著刪除的表"],
      rows.flatMap((row) => row.cascades.map((one) => [row.version, code(one.table), list(one.children)])),
    ),
    "### 觸發器",
    rows
      .filter((row, index) => index === 0 || row.added.length || row.changed.length || row.removed.length)
      .map((row) => {
        const parts = [
          ["新增", row.added],
          ["改寫", row.changed],
          ["移除", row.removed],
        ].filter(([, names]) => names.length);
        const changes = parts.map(([name, names]) => `  - ${name} ${names.length}：${list(names)}`);
        return [
          `- 版本 ${row.version}：共 ${row.triggers} 個，\`sessions\` 上 ${row.onSessions.length} 個`,
          ...changes,
        ].join("\n");
      })
      .join("\n"),
    "沒列出的版本，觸發器與前一版相同。",
  ];
}

const parts = [
  "# 盤點：寫入語句、觸發器與遷移",
  "由程式從原始碼產生，不要手改。重跑：`pnpm build && node docs/experiments/p4-close/inventory.mjs`；加 `--check` 只比對。",
  ...writesText(writeInventory()),
  ...migrationsText(migrationInventory()),
];
removeWorkspaces();
const text = await format(parts.join("\n\n"), { ...(await resolveConfig(FILE)), parser: "markdown" });
if (!process.argv.includes("--check")) writeFileSync(FILE, text);
else if (readFileSync(FILE, "utf8") !== text) {
  console.error("inventory.md is not what the source gives; run this without --check.");
  process.exitCode = 1;
}
