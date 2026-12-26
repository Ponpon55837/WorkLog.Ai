// Opens the agreed file and the built product on the same screen with the same record, and measures both.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const AGREED_FILE = "tests/fixtures/agreed/workbench.html";
export const SCREENS = ["home", "log", "know", "pages", "pending", "graph", "report", "manage"];
const collect = readFileSync(new URL("./collect.js", import.meta.url), "utf8");
export const VIEW = {
  viewport: { width: 1440, height: 900 },
  locale: "zh-TW",
  timezoneId: "Asia/Taipei",
  colorScheme: "dark",
  reducedMotion: "reduce",
};
const agreedUrl = (screen) => `${pathToFileURL(AGREED_FILE).href}#${screen}`;

/**
 * The agreed file asks a font service for its typeface; the product is local and asks nobody. Both are measured with
 * the machine's own fonts, so a difference in type is a difference in the styles and not in what the network gave.
 */
async function agreedPage(browser) {
  const page = await browser.newPage(VIEW);
  await page.route(/^https?:/, (route) => route.abort());
  return page;
}

/** The agreed file's own records, for the product to be given the same ones. */
export async function agreedData(browser) {
  const page = await agreedPage(browser);
  await page.goto(agreedUrl("graph"));
  const input = await page.evaluate(() => {
    /* global DATA, X, PLACES */
    const threads = PLACES.filter((place) => place.works).map((t) => ({
      id: t.key,
      project: "",
      name: t.project,
      works: t.works,
    }));
    return { main: { data: DATA, extra: X }, threads, projects: DATA.projects };
  });
  await page.close();
  const byName = new Map(input.projects.map((p) => [p.name, p.id]));
  for (const thread of input.threads) thread.project = byName.get(thread.name) ?? thread.name;
  return { main: input.main, graph: { threads: input.threads, projects: input.projects, singles: 18 } };
}

export async function measureAgreed(browser, shot) {
  const page = await agreedPage(browser);
  const result = {};
  for (const screen of SCREENS) {
    await page.goto("about:blank");
    await page.goto(agreedUrl(screen));
    await page.evaluate(() => document.fonts.ready);
    result[screen] = await page.evaluate(collect);
    await shot?.(page, screen);
  }
  await page.close();
  return result;
}

/** Each screen opened on the record the agreed one shows. */
const PRODUCT = {
  home: { path: "/dashboard", open: "登入改成電子郵件驗證碼，不再支援密碼" },
  log: { path: "/sessions", open: "登入改成電子郵件驗證碼" },
  know: { path: "/knowledge/list", open: "登入只用信箱驗證碼" },
  pages: { path: "/knowledge/pages", open: "登入與帳號怎麼運作" },
  pending: { path: "/knowledge/candidates", open: "登入改成電子郵件驗證碼，不再支援密碼" },
  graph: { path: "/graph" },
  report: { path: "/reports" },
  manage: { path: "/projects", open: "海灣書店" },
};

/** `urls` names the server each screen is read from; `mutate` breaks the page on purpose, to prove it is seen. */
export async function measureProduct(browser, urls, { shot, mutate, before } = {}) {
  const context = await browser.newContext(VIEW);
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date("2026-12-25T14:30:00+08:00"));
  const result = {};
  const missed = [];
  for (const screen of SCREENS) {
    const { path, open } = PRODUCT[screen];
    await before?.(screen);
    await page.goto(urls(screen) + path);
    await page.waitForLoadState("networkidle");
    if (open) {
      const target = page.locator(".workbench__list, .workbench__body, aside").getByText(open, { exact: true }).first();
      await target.click({ timeout: 4000 }).catch(() => missed.push(`${screen}: 清單裡點不到「${open}」`));
    }
    await page
      .locator(".workbench__reader:visible, .ui-side-panel--in-page")
      .locator("h1:visible, h2:visible")
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => missed.push(`${screen}: 閱讀區沒有標題`));
    await page.waitForLoadState("networkidle");
    await page.locator(".ui-skeleton").first().waitFor({ state: "detached", timeout: 5000 });
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(700, 895);
    if (mutate) await page.evaluate(`(${mutate})(${JSON.stringify(screen)})`);
    result[screen] = await page.evaluate(collect);
    await shot?.(page, screen);
  }
  await context.close();
  return { result, missed };
}
