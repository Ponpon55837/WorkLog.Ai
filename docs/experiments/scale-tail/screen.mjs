/*
 * Opening the overview in Chromium: when its largest content is painted and when its last data request is answered.
 * `node screen.mjs --work=<directory> --tier=M [--root=<build>] [--database=<file>] [--runs=5]`
 */
import console from "node:console";
import { createRequire } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { copyOfData, median, option, root, round, startServer } from "./lib.mjs";

const { chromium } = createRequire(join(root, "package.json"))("@playwright/test");
const copy = copyOfData("screen");
const browser = await chromium.launch(process.env.WI_CHROMIUM ? { executablePath: process.env.WI_CHROMIUM } : {});
const server = await startServer(copy, 4833);
const painted = [];
const answered = [];
try {
  await sleep(4_000);
  for (let run = -1; run < Number(option("runs", "5")); run += 1) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-TW" });
    const page = await context.newPage();
    let underWay = 0;
    let changed = Date.now();
    const data = (request) => request.url().includes("/api/") && !request.url().includes("/api/events");
    page.on("request", (request) => data(request) && ((underWay += 1), (changed = Date.now())));
    for (const event of ["requestfinished", "requestfailed"])
      page.on(event, (request) => data(request) && ((underWay -= 1), (changed = Date.now())));
    await page.goto("http://127.0.0.1:4833/dashboard");
    while (underWay > 0 || Date.now() - changed < 600) await sleep(20);
    const [last, largest] = await page.evaluate(async () => [
      Math.max(...globalThis.performance.getEntriesByType("resource").filter((e) => e.name.includes("/api/") && !e.name.includes("/api/events")).map((e) => e.responseEnd)),
      await new Promise((done) => new globalThis.PerformanceObserver((list) => done(list.getEntries().at(-1).startTime)).observe({ type: "largest-contentful-paint", buffered: true })),
    ]);
    await context.close();
    if (run < 0) continue;
    painted.push(largest);
    answered.push(last);
  }
} finally {
  await browser.close();
  await server.stop();
  copy.remove();
}
console.log(JSON.stringify({ painted: round(median(painted)), slowestPainted: round(Math.max(...painted)), answered: round(median(answered)), slowestAnswered: round(Math.max(...answered)) }));
