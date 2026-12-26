// 量定案檔八個畫面。用法：node probe-agreed.mjs <workbench.html 絕對路徑> <輸出.json> [截圖資料夾]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire("/home/user/WorkLog.Ai/");
const { chromium } = require("playwright");
const [file, out, shots] = process.argv.slice(2);
const collect = readFileSync(new URL("./collect.js", import.meta.url), "utf8");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-TW", colorScheme: "dark", reducedMotion: "reduce" });
const result = {};
for (const screen of ["home", "log", "know", "pages", "pending", "graph", "report", "manage"]) {
  await page.goto("about:blank");
  await page.goto(`file://${file}#${screen}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  result[screen] = await page.evaluate(collect);
  if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: `${shots}/${screen}-agreed.png` }); }
}
writeFileSync(out, JSON.stringify(result, null, 1));
await browser.close();
for (const [k, v] of Object.entries(result)) console.log(k, v.texts.length, v.controls.length, v.icons.length);
