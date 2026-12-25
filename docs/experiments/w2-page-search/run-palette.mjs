// What the product does today (`pnpm build` first): the palette, the page deep link, and the way to a paragraph by hand.
import console from "node:console";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { URL, fileURLToPath } from "node:url";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { searchPages } from "./model.mjs";

const { chromium } = createRequire(import.meta.url)("@playwright/test");
const repository = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const directory = mkdtempSync(join(tmpdir(), "w2-page-search-web-"));
const database = join(directory, "facts.db");
const port = 5981;
const home = join(directory, "home");
mkdirSync(home);
const env = {
  ...process.env, HOME: home, WORK_INTELLIGENCE_PORT: String(port), WORK_INTELLIGENCE_DB: database, WORK_INTELLIGENCE_BACKUP: "off",
  WORK_INTELLIGENCE_BACKUP_DIR: join(directory, "backups"), WORK_INTELLIGENCE_CONFIG_DIR: join(home, "config"), WORK_INTELLIGENCE_ALLOWED_ORIGINS: "",
};

const store = new WorkIntelligenceStore(database, { backup: { directory: join(directory, "backups") } });
const pageOf = {};
for (const name of ["Apiary", "Orchard"]) {
  const root = join(directory, name);
  mkdirSync(root);
  store.updateProject(store.addProject(name, root).id, { status: "tracked" });
  const session = store.finalizeSession({
    projectRoot: root, idempotencyKey: name, title: "Source", summary: "Source.",
    workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] }, changedFiles: [], verification: { status: "passed" },
  }).session.id;
  const { page } = store.requestKnowledgePageUpdate({ projectRoot: root, slug: "release-rules", title: "發版規則", question: "怎麼發版？" });
  store.updateKnowledgePage({
    pageId: page.id,
    sections: Array.from({ length: 6 }, (_, index) => ({
      heading: `第 ${index + 1} 段`, sourceSessionIds: [session],
      content: `${"先確認目前狀態，再依序執行，最後核對結果。".repeat(18)}${index === 4 && name === "Orchard" ? "簽章輪替排程在每季第一週。" : ""}`,
    })),
  });
  pageOf[name] = page;
}
const model = searchPages(store.db, "簽章輪替排程");
store.close();

const server = spawn(process.execPath, ["tests/e2e/server.mjs"], { cwd: repository, env, stdio: "ignore" });
const base = `http://127.0.0.1:${port}`;
let browser;
try {
  for (let tries = 0; tries < 100; tries += 1) {
    if (await globalThis.fetch(`${base}/api/health`).then((response) => response.ok, () => false)) break;
    await sleep(100);
  }
  // PLAYWRIGHT_CHROMIUM names an installed browser when the pinned one is not.
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM });
  const page = await browser.newPage({ locale: "zh-TW", viewport: { width: 1280, height: 800 } });
  const paletteFor = async (words) => {
    await page.goto(`${base}/dashboard`);
    await page.keyboard.press("Control+k");
    const palette = page.locator(".palette");
    await palette.getByRole("combobox").fill(words);
    await sleep(900);
    const options = await palette.getByRole("option").allInnerTexts();
    return options.length > 0 ? options : [await palette.getByRole("status").first().innerText()];
  };
  console.log("palette, a word in a page's text:", await paletteFor("簽章輪替排程"));
  console.log("palette, a page's title:", await paletteFor("發版規則"));
  console.log("prototype, the same word:", JSON.stringify(model.items.map(({ projectName, title, sections }) => ({ projectName, title, sections }))));

  await page.goto(`${base}/knowledge/pages?project=${pageOf.Orchard.projectId}&knowledgePage=${pageOf.Orchard.id}`);
  const panel = page.getByRole("dialog", { name: "知識頁" });
  await panel.waitFor();
  await sleep(300);
  const heading = panel.getByRole("heading", { name: "第 5 段" });
  console.log("deep link, top of the hit section (window 800 high):", Math.round((await heading.boundingBox()).y));
  console.log("deep link, focused element:", await page.evaluate(() => globalThis.document.activeElement?.getAttribute("aria-label") ?? globalThis.document.activeElement?.tagName));

  for (const [name, query] of [
    ["page id that does not exist", "knowledgePage=00000000-0000-4000-8000-000000000000"],
    ["another project filtered", `project=${pageOf.Apiary.projectId}&knowledgePage=${pageOf.Orchard.id}`],
  ]) {
    await page.goto(`${base}/knowledge/pages?${query}`);
    await page.getByTestId("knowledge-page-row").first().waitFor();
    await sleep(500);
    const shown = await panel.count();
    const notices = await page.locator("[role=alert], .ui-toast, .toast").allInnerTexts();
    console.log(`deep link, ${name}: panels ${shown}, notices ${JSON.stringify(notices)}, address keeps the page ${page.url().includes("knowledgePage=")}`);
  }
} finally {
  await browser?.close();
  server.kill();
  rmSync(directory, { recursive: true, force: true });
}
