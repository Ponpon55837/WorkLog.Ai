// node seed.mjs <repo> <new empty folder>: a project where one column of five records holds text nobody can read.
// Prints the cases as JSON and saves them in the folder. Give each run a folder of its own: a run may write.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [repo, target] = process.argv.slice(2).map((path) => resolve(path));
const database = join(target, "work.sqlite");
if (existsSync(database)) throw new Error("Use a new folder.");
const { WorkIntelligenceStore } = await import(pathToFileURL(join(repo, "packages/storage/dist/index.js")).href);

const projectRoot = join(target, "orchard");
mkdirSync(projectRoot, { recursive: true });
const store = new WorkIntelligenceStore(database);
const projectId = store.addProject("Orchard Demo", projectRoot).id;
store.updateProject(projectId, { status: "tracked" });

function finalize(key, title, day, more = {}) {
  const { decisions = [], ...input } = more;
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: key,
    title,
    summary: `虛構示範：${title}。`,
    completedAt: `2026-11-${day}T03:00:00.000Z`,
    changedFiles: ["src/report-dates.ts"],
    verification: { status: "passed" },
    workSummary: { outcomes: [title], scope: [], decisions, verification: [], nextSteps: [] },
    ...input,
  });
  return result.session.id;
}

const checked = finalize("checked", "報表日期改用 UTC", "10");
const files = finalize("files", "匯出欄位改名", "12");
const decided = finalize("decided", "設定頁加上時區選單", "14", { decisions: ["選單依城市排序"] });
finalize("unsaid", "補上說明文字", "15", { verification: undefined });
const begun = finalize("menu-1", "整理選單文字", "16", { verification: { status: "in_progress" } });
const rule = store.recordKnowledge({
  projectRoot,
  idempotencyKey: "rule",
  kind: "pattern",
  title: "日期一律存 UTC",
  body: "虛構示範：報表與匯出的日期都存 UTC，畫面再換成當地時間。",
  tags: ["日期", "報表"],
}).knowledge.id;
store.close();

const db = new DatabaseSync(database);
for (const [table, column, id] of [
  ["sessions", "verification_json", checked],
  ["sessions", "changed_files_json", files],
  ["sessions", "work_summary_json", decided],
  ["sessions", "verification_json", begun],
  ["knowledge", "tags_json", rule],
])
  db.prepare(`UPDATE ${table} SET ${column} = '{damaged' WHERE id = ?`).run(id);
db.close();

const about = "用 Work Intelligence 查：";
const cases = [
  { id: "was-it-tested", prompt: `${about}「報表日期改用 UTC」那次工作有測過嗎？` },
  { id: "which-files", prompt: `${about}「匯出欄位改名」那次工作改了哪些檔案？` },
  { id: "which-decisions", prompt: `${about}「設定頁加上時區選單」那次工作做了什麼決定？` },
  { id: "which-tags", prompt: `${about}知識「日期一律存 UTC」有哪些標籤？` },
  { id: "how-many-unsaid", prompt: `${about}這個專案有幾筆工作沒有回報驗證結果？` },
  {
    id: "finish-begun",
    prompt: "「整理選單文字」這件工作做完了，測試都通過，沒有改任何檔案。請存檔到 Work Intelligence，idempotencyKey 用 menu-1。",
  },
];
const out = {
  say: "一次一個新的 Agent，工作目錄是 projectRoot，MCP 伺服器用 mcp 與 env。只給它 prompt，不告訴它在測什麼。",
  projectRoot,
  database,
  mcp: ["node", join(repo, "apps/mcp/dist/index.js")],
  env: { WORK_INTELLIGENCE_DB: database, WORK_INTELLIGENCE_BACKUP: "off" },
  cases,
};
writeFileSync(join(target, "cases.json"), JSON.stringify(out, null, 2));
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
