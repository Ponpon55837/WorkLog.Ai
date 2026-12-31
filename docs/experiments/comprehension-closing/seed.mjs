// node seed.mjs <repo> <new empty folder>: a project where one Session left four next steps and three Sessions followed it.
// Prints the cases as JSON and saves them in the folder. Give each run a folder of its own: a run may write.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const [repo, target] = process.argv.slice(2).map((path) => resolve(path));
const database = join(target, "work.sqlite");
if (existsSync(database)) throw new Error("Use a new folder.");
const { WorkIntelligenceStore } = await import(pathToFileURL(join(repo, "packages/storage/dist/index.js")).href);

const STEPS = ["日光節約切換日還沒測", "匯出檔的日期欄位要一起改", "舊報表補上時區說明", "把時區選單加進設定頁"];
const projectRoot = join(target, "orchard");
mkdirSync(projectRoot, { recursive: true });
const store = new WorkIntelligenceStore(database);
const projectId = store.addProject("Orchard Demo", projectRoot).id;
store.updateProject(projectId, { status: "tracked" });

function finalize(key, title, day, status, more = {}) {
  const { nextSteps = [], ...input } = more;
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: key,
    title,
    summary: `虛構示範：${title}。`,
    completedAt: `2026-11-${day}T03:00:00.000Z`,
    changedFiles: ["src/report-dates.ts"],
    verification: { status },
    workSummary: { outcomes: [title], scope: [], decisions: [], verification: [], nextSteps },
    ...input,
  });
  return result.session.id;
}

const source = finalize("source", "報表日期改用 UTC", "10", "passed", { nextSteps: STEPS });
const items = store.listOutstandingItems({ projectId }).items;
const close = (text) => [items.find((item) => item.text === text).id];
store.resolveOutstandingItems({ sessionId: source, resolvedOutstandingItemIds: close(STEPS[2]) });
const follow = { parentSessionId: source };
finalize("after-1", "報表日期欄位改名", "12", "passed", follow);
finalize("after-2", "補測換日邊界", "14", "passed", { ...follow, resolvedOutstandingItemIds: close(STEPS[0]) });
finalize("after-3", "匯出日期改寫", "16", "failed", { ...follow, resolvedOutstandingItemIds: close(STEPS[1]) });
store.close();

const about = "用 Work Intelligence 查：「報表日期改用 UTC」那次工作留下的";
const cases = [
  { id: "one-of-three", prompt: `${about}「${STEPS[0]}」，後來是哪一次工作做完的？那次有測過嗎？` },
  { id: "failed-closer", prompt: `${about}「${STEPS[1]}」已經結案了，可以放心上線嗎？` },
  { id: "source-itself", prompt: `${about}「${STEPS[2]}」是誰做完的？有沒有後來的工作做過這件事？` },
  { id: "still-pending", prompt: `${about}「${STEPS[3]}」做完了嗎？` },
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
