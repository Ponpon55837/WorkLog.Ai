// A person at the browser, counted: every click, every text typed and every key pressed is one step.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { performance } from "node:perf_hooks";
import { chromium } from "@playwright/test";

let browser;
export async function openBrowser() {
  const executablePath = process.env.WI_PLAYWRIGHT_CHROMIUM;
  browser ??= await chromium.launch(executablePath && existsSync(executablePath) ? { executablePath } : {});
  return browser;
}
export async function closeBrowser() {
  await browser?.close();
  browser = undefined;
}

/** The web app of one build in a tab of its own. */
export async function person(side) {
  const words = JSON.parse(readFileSync(join(side.root, "apps/web/src/i18n/locales/zh-TW.json"), "utf8"));
  const base = await side.listen();
  const context = await (
    await openBrowser()
  ).newContext({
    baseURL: base,
    locale: "zh-TW",
    timezoneId: "UTC",
    reducedMotion: "reduce",
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  let started = performance.now();
  const steps = [];
  return {
    page,
    /** The text of one i18n key in this build. */
    word: (key) => key.split(".").reduce((at, part) => at[part], words),
    async goto(path) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      steps.length = 0;
      started = performance.now();
    },
    async click(locator, what) {
      await locator.click();
      steps.push(`click ${what}`);
    },
    async type(text) {
      await page.keyboard.type(text);
      steps.push(`type ${text}`);
    },
    async press(key) {
      await page.keyboard.press(key);
      steps.push(`press ${key}`);
    },
    /** A step outside the web app, such as the browser's own find: counted, not made. */
    count: (what) => void steps.push(what),
    /** What it took since the page was opened. */
    taken: () => ({ steps: steps.length, how: [...steps], ms: Math.round(performance.now() - started) }),
    close: () => context.close(),
  };
}
