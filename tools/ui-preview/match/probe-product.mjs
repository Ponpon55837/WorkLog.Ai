// 量成品八個畫面。用法：node probe-product.mjs <成品網址> <輸出.json> [截圖資料夾] [改壞用的 js 檔]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire("/home/user/WorkLog.Ai/");
const { chromium } = require("playwright");
const [base, out, shots, mutation] = process.argv.slice(2);
const collect = readFileSync(new URL("./collect.js", import.meta.url), "utf8");
const mutate = mutation ? readFileSync(mutation, "utf8") : null;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-TW", timezoneId: "Asia/Taipei", colorScheme: "dark", reducedMotion: "reduce" });
const page = await context.newPage();
await page.clock.setFixedTime(new Date("2026-12-25T14:30:00+08:00")); // 定案的「現在」
const reader = ".workbench__reader:visible, .ui-side-panel--in-page";
const row = (text) => page.locator(".workbench__list, .workbench__body, aside").getByText(text, { exact: true }).first();
// 每個畫面開到和定案同一筆
const screens = {
  home: { path: "/dashboard", open: "登入改成電子郵件驗證碼，不再支援密碼", alt: "不再支援密碼登入" },
  log: { path: "/sessions", open: "登入改成電子郵件驗證碼" },
  know: { path: "/knowledge/list", open: "登入只用信箱驗證碼" },
  pages: { path: "/knowledge/pages", open: "登入與帳號怎麼運作" },
  pending: { path: "/knowledge/candidates", open: "登入改成電子郵件驗證碼，不再支援密碼", alt: "不再支援密碼登入" },
  graph: { path: "/graph", open: "登入改成電子郵件驗證碼" },
  report: { path: "/reports" },
  manage: { path: "/projects", open: "海灣書店" },
};
const result = {}, notes = {};
for (const [screen, { path, open, alt }] of Object.entries(screens)) {
  await page.goto(base + path);
  await page.waitForLoadState("networkidle");
  notes[screen] = [];
  if (open) {
    let target = row(open);
    if (!(await target.count()) && alt) target = page.getByText(alt, { exact: false }).first();
    if (await target.count()) await target.click().catch((e) => notes[screen].push(`點不到「${open}」：${e.message.split("\n")[0]}`));
    else notes[screen].push(`清單裡找不到「${open}」`);
  }
  await page.locator(reader).locator("h1:visible, h2:visible").first().waitFor({ timeout: 8000 }).catch(() => notes[screen].push("閱讀區沒有標題"));
  await page.waitForLoadState("networkidle");
  await page.locator(".ui-skeleton").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => notes[screen].push("骨架沒有消失"));
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(700, 895);
  await page.waitForTimeout(300);
  if (mutate) await page.evaluate(`(${mutate})(${JSON.stringify(screen)})`);
  result[screen] = await page.evaluate(collect);
  result[screen].url = page.url().replace(base, "");
  if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: `${shots}/${screen}-product.png` }); }
}
writeFileSync(out, JSON.stringify(result, null, 1));
await browser.close();
for (const [k, v] of Object.entries(result)) console.log(k, v.texts.length, v.controls.length, v.icons.length, v.url, notes[k].join("；"));
