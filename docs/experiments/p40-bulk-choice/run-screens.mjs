// The import preview with the questions block: two languages, two widths, and what the presses do. The page and server are
// the product's (`pnpm build` first); only the answer to the upload is made up, because the API has no questions yet.
//   node run-screens.mjs
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { check, finish, ROOT, scratch } from "../p40-version-trigger/lib.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const texts = createRequire(import.meta.url)("../../../apps/web/src/i18n/locales/zh-TW.json").projects;
const PORT = 5988;
const out = join(import.meta.dirname, "screens");
mkdirSync(out, { recursive: true });
const server = spawn("node", ["tests/e2e/server.mjs"], { cwd: ROOT, stdio: "inherit", env: { ...process.env, WORK_INTELLIGENCE_DB: join(scratch, "screens.sqlite"), WORK_INTELLIGENCE_BACKUP_DIR: join(scratch, "backups"), WORK_INTELLIGENCE_PORT: String(PORT) } });
const file = join(scratch, "fictional-export.json");
writeFileSync(file, "{}");

const TITLES = [["sessions", "調整閥門讀數的顯示"], ["knowledge", "閥門讀數要先換算單位"], ["session_decisions", "保留舊的讀數格式"], ["outstanding_items", "補上低溫時的量測"], ["knowledge_pages", "架構與慣例"], ["sessions", "整理量測報告"], ["knowledge", "感測器重開後要等 2 秒"]];
const questions = (n) =>
  Array.from({ length: n }, (_, at) => {
    const [table, title] = TITLES[at % TITLES.length];
    const [early, late] = [`2030-03-${10 + (at % 9)}T02:10:00.000Z`, `2030-03-${20 + (at % 9)}T07:40:00.000Z`];
    const fileLater = at % 12 < 7;
    return { keys: [`${table} ${at}`], table, title: at < TITLES.length ? title : `${title} ${at}`, fileUpdatedAt: fileLater ? late : early, localUpdatedAt: fileLater ? early : late };
  });
const staged = (n) => ({
  stagingId: "fictional",
  expiresAt: "2099-01-01T00:00:00.000Z",
  header: { schemaVersion: 1, exportedAt: "2030-04-01T00:00:00.000Z", scope: { type: "all" }, projects: [{ id: "p", name: "Fictional" }] },
  preview: { outcome: "project_data_import_preview", planDigest: "0", strategy: "newer-wins", additions: { sessions: 31, knowledge: 6 }, updates: { sessions: 4 }, keptLocal: { sessions: 3 }, skipped: { sessions: 120 }, conflicts: {}, renumbered: {}, replacedLocal: {}, writesData: true, selectedProjects: [{ id: "p", name: "Fictional", sourceRootPath: "/work/fictional", rootPath: "/work/fictional", resolution: "existing" }], remappedPaths: [], autoRemaps: [], conflictDetails: [], conflictDetailsTruncated: false, conflictGroups: [], questions: questions(n) },
});

const browser = await chromium.launch();
try {
  const first = await browser.newPage();
  for (let tries = 0; !(await first.goto(`http://127.0.0.1:${PORT}/`).catch(() => undefined)); tries += 1) {
    if (tries > 100) throw new Error("the server does not answer");
    await wait(100);
  }
  await first.close();
  const open = async (locale, width, n) => {
    const page = await browser.newPage({ locale, viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce", colorScheme: "dark" });
    await page.route("**/api/import/staged**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(staged(n)) }));
    await page.goto(`http://127.0.0.1:${PORT}/projects/backup`);
    await page.locator('input[type="file"]').first().setInputFiles(file);
    const block = page.getByTestId("project-import-questions");
    await block.waitFor();
    return { page, block };
  };
  for (const locale of ["zh-TW", "en-US"])
    for (const width of [1280, 375]) {
      const { page, block } = await open(locale, width, 12);
      const all = block.locator(".import-questions__all button");
      check(`${locale} ${width}: two buttons on each of the two groups`, (await all.count()) === 4);
      await all.nth(0).click();
      check(`${locale} ${width}: the block and its buttons are inside the screen`, await block.evaluateAll(([each], wide) => { const { left, right } = each.getBoundingClientRect(); return left >= 0 && right <= wide; }, width) && (await all.evaluateAll((each, wide) => each.every((one) => one.getBoundingClientRect().right <= wide), width)));
      await page.setViewportSize({ width, height: 1500 });
      await block.scrollIntoViewIfNeeded();
      await block.screenshot({ path: join(out, `${locale}-${width}.png`) });
      await page.close();
    }
  const say = (values) => texts.questionsChosen.replace(/\{(\w+)\}/g, (_, name) => values[name]);
  const { page, block } = await open("zh-TW", 1280, 150);
  const summary = block.getByTestId("project-import-questions-summary");
  await block.locator(".import-questions__all button").nth(0).click();
  const later = questions(150).filter(({ fileUpdatedAt, localUpdatedAt }) => fileUpdatedAt > localUpdatedAt).length;
  check("one press answers its whole group, the rows not drawn too, and no other", (await summary.textContent()).includes(say({ file: later, local: 0, open: 150 - later })), await summary.textContent());
  await block.getByRole("radio", { name: texts.keepLocalCopy }).first().click();
  check("one row can be answered the other way afterwards", (await summary.textContent()).includes(say({ file: later - 1, local: 1, open: 150 - later })), await summary.textContent());
  await block.getByRole("button", { name: texts.clearChoices }).click();
  check("one press clears all", (await summary.textContent()).includes(say({ file: 0, local: 0, open: 150 })), await summary.textContent());
  await page.close();
  for (const [n, buttons] of [[1, 0], [4, 0], [5, 4]]) {
    const small = await open("zh-TW", 1280, n);
    // All five of the fixture are in one group, so one pair.
    const count = await small.block.locator(".import-questions__all button").count();
    check(`${n} questions: ${buttons ? "buttons" : "no buttons"} for all`, count > 0 === buttons > 0, String(count));
    await small.page.close();
  }
} finally {
  await browser.close();
  server.kill();
}
finish();
