#!/usr/bin/env node
// Time to switch tabs with 200 backups: from the click to the finished layout, and to the next painted frame.
// node cost.mjs > cost.out
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const PREVIEW = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "preview.html")).href;
const ROUNDS = 40;
const browser = await chromium.launch();
process.stdout.write(`${await browser.version()}，每格 ${ROUNDS} 次，中位數（95 百分位），毫秒\n`);
process.stdout.write("版本 | 切換 | 版面完成 | 畫出下一格 | #app 內元素數\n");
for (let turn = 0; turn < 2; turn += 1) {
  for (const version of turn === 0 ? ["current", "new"] : ["new", "current"]) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 940 } });
    await page.goto(`${PREVIEW}#scenario=list200&tab=data&quick=1&version=${version}`);
    const frame = await (await page.waitForSelector("iframe")).contentFrame();
    await frame.waitForSelector("[data-id=restore-item-199]");
    const rows = await frame.evaluate(async (rounds) => {
      const times = { data: [], status: [] };
      let elements = 0;
      for (let round = -5; round < rounds; round += 1) {
        for (const tab of ["status", "data"]) {
          const start = performance.now();
          document.querySelector(`[role=tab][data-tab=${tab}]`).click();
          document.getElementById("app").getBoundingClientRect();
          const laid = performance.now() - start;
          await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
          if (round >= 0) times[tab].push([laid, performance.now() - start]);
          if (tab === "data") elements = document.querySelectorAll("#app *").length;
          await new Promise((done) => setTimeout(done, 20));
        }
      }
      const at = (values, part) => values.toSorted((a, b) => a - b)[Math.floor(values.length * part)].toFixed(1);
      return Object.entries(times).map(([tab, list]) => [tab, ...[0, 1].map((i) => `${at(list.map((x) => x[i]), 0.5)}（${at(list.map((x) => x[i]), 0.95)}）`), tab === "data" ? elements : ""]);
    }, ROUNDS);
    for (const row of rows) process.stdout.write(`${version === "new" ? "新版" : "現況"} | 到「${row[0] === "data" ? "資料" : "狀態"}」 | ${row.slice(1).join(" | ")}\n`);
    await page.close();
  }
}
await browser.close();
