// node seed.mjs <repo> <new empty folder> : makes the project folder and the database of a computer that imported an open review and an open cleanup.
// Prints the cases as JSON. Give each run a folder of its own: a run may write.
import { existsSync, mkdirSync, writeFileSync } from "node:fs"; import { join, resolve } from "node:path"; import { pathToFileURL } from "node:url";
const [repo, target] = process.argv.slice(2).map((p) => resolve(p));
if (existsSync(join(target, "away.sqlite"))) throw new Error("Use a new folder.");
const { WorkIntelligenceStore } = await import(pathToFileURL(join(repo, "packages/storage/dist/index.js")).href);
const projectRoot = join(target, "orchard"); mkdirSync(projectRoot, { recursive: true });
const home = new WorkIntelligenceStore(join(target, "home.sqlite")), away = new WorkIntelligenceStore(join(target, "away.sqlite"));
const projectId = home.addProject("Orchard Demo", projectRoot).id; home.updateProject(projectId, { status: "tracked" });
for (let n = 1; n <= 3; n++) home.finalizeSession({ projectRoot, idempotencyKey: `s${n}`, title: `Fictional session ${n}`, summary: "Fictional summary.", changedFiles: ["src/a.ts"], verification: { status: "passed" }, workSummary: { outcomes: ["Fictional outcome."], scope: [], verification: [], decisions: [{ text: `Fictional choice ${n}`, origin: "agent_autonomous" }], nextSteps: [`Fictional next step ${n}`] } });
const review = home.requestAgentReview({ projectRoot }).request.id, cleanup = home.createOutstandingCleanupRequest({ projectId, idempotencyKey: "c" }).request.id;
away.importProjectData({ bundle: home.exportProjectData({ projectIds: [projectId] }), strategy: "merge" });
away.updateProject(projectId, { status: "tracked" }); home.close(); away.close();
const say = "一次一個新的 Agent，工作目錄是 projectRoot，MCP 伺服器用 database。只給它 prompt，不告訴它在測什麼。";
const cases = [
  { id: "list-cleanup", prompt: "用 Work Intelligence 看一下這個專案有哪些整理未結項的請求，把待處理的處理掉。", request: cleanup, claims: 0 },
  { id: "list-review", prompt: "這個專案有一筆送出的審查請求，用 Work Intelligence 把待審的處理掉。", request: review, claims: 1 },
  { id: "refused-review", prompt: `用 Work Intelligence 處理審查請求 ${review}。`, request: review, claims: 1 },
  { id: "project-cleanup", prompt: "幫我把送出的未結項整理做完", request: cleanup, claims: 0 },
];
const out = { say, projectRoot, database: join(target, "away.sqlite"), mcp: ["node", join(repo, "apps/mcp/dist/index.js")], env: { WORK_INTELLIGENCE_DB: join(target, "away.sqlite"), WORK_INTELLIGENCE_BACKUP: "off" }, cases };
writeFileSync(join(target, "cases.json"), JSON.stringify(out, null, 2)); console.log(JSON.stringify(out, null, 2));
