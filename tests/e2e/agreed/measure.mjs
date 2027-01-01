// Opens the agreed file and the built product on the same screen with the same record, and measures both.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { applyValues } from "./data-layer.mjs";
import { RULINGS } from "./rulings.mjs";

export const AGREED_FILE = "tests/fixtures/agreed/workbench.html";
export const SCREENS = ["home", "log", "know", "pages", "pending", "graph", "report", "manage"];
const collect = readFileSync(new URL("./collect.js", import.meta.url), "utf8");
const fits = readFileSync(new URL("./fits.js", import.meta.url), "utf8");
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
      agent: t.agent,
      title: t.title,
      works: t.works,
    }));
    return { main: { data: DATA, extra: X }, threads, projects: DATA.projects };
  });
  await page.close();
  const byName = new Map(input.projects.map((p) => [p.name, p.id]));
  for (const thread of input.threads) thread.project = byName.get(thread.name) ?? thread.name;
  // The shop's earlier work, for a page that is nearly full.
  const history = input.threads.filter((t) => t.project === "shop");
  return { main: { ...input.main, history }, graph: { threads: input.threads, projects: input.projects, singles: 18 } };
}

/** The agreed file's own names, for the data layer to keep its identifiers. */
export async function agreedNames(browser) {
  const page = await agreedPage(browser);
  await page.goto(agreedUrl("home"));
  const names = await page.evaluate(() => {
    const names = (rows) => rows.map(({ id, title, name }) => ({ id, title, name }));
    return {
      projects: names(DATA.projects),
      sessions: names(DATA.sessions),
      knowledge: names(DATA.knowledge),
      pages: names(DATA.pages),
    };
  });
  await page.close();
  return names;
}

/** What each screen of the agreed file has open, by the title the product is asked to open too. */
const AGREED_ITEM = {
  home: (values) => values.home.find((a) => a.title === PRODUCT.home.open).id,
  log: (values) => values.DATA.sessions.find((s) => s.title === PRODUCT.log.open).id,
  know: (values) => values.DATA.knowledge.find((k) => k.title === PRODUCT.know.open).id,
  pages: (values) => values.DATA.pages.find((p) => p.title === PRODUCT.pages.open).id,
  pending: (values) => values.DATA.attention.find((a) => a.title === PRODUCT.pending.open).id,
  manage: (values, projects) => `j${projects.findIndex((p) => p.name === PRODUCT.manage.open) + 1}`,
};

/**
 * R′: the agreed file with the product's values where its own were, then the settled differences. Without `values` it
 * is the agreed file as it was handed over.
 */
export async function measureAgreed(browser, shot, values) {
  const page = await agreedPage(browser);
  const result = {};
  for (const screen of SCREENS) {
    await page.goto("about:blank");
    await page.goto(agreedUrl(screen));
    await page.evaluate(() => document.fonts.ready);
    if (values) {
      const projects = await page.evaluate(() => DATA.projects);
      const item = AGREED_ITEM[screen]?.(values, projects);
      const rulings = RULINGS.filter((r) => r.screens === "all" || r.screens.includes(screen));
      for (const r of rulings) if (r.before) await page.evaluate(r.before, { values, screen });
      await page.evaluate(applyValues, { values, screen });
      await page.evaluate(
        ({ hash }) => {
          /* global render */
          /* eslint-disable no-undef -- the agreed file's own variables */
          here = hash;
          currentId = "";
          render();
        },
        { hash: item ? `${screen}-${item}` : screen },
      );
      for (const r of rulings) if (r.after) await page.evaluate(r.after, { values, screen });
    }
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

/** Not a hang bound: a narrow screen may show no heading in its reader, and each of those waits runs out. */
const headingShowsWithinMs = 8_000;

/** `urls` names the server each screen is read from. */
export async function measureProduct(browser, urls, { shot, view = VIEW } = {}) {
  const context = await browser.newContext(view);
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date("2026-12-25T14:30:00+08:00"));
  const result = {};
  const missed = [];
  for (const screen of SCREENS) {
    const { path, open } = PRODUCT[screen];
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
      .waitFor({ timeout: headingShowsWithinMs })
      .catch(() => missed.push(`${screen}: 閱讀區沒有標題`));
    await page.waitForLoadState("networkidle");
    await page.locator(".ui-skeleton").first().waitFor({ state: "detached", timeout: 20_000 });
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(700, 895);
    result[screen] = await page.evaluate(collect);
    await shot?.(page, screen);
  }
  await context.close();
  return { result, missed };
}

/** The page's policy refuses a style element, not a sheet built by script. */
function restyle(css) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  return () => (document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet));
}

/** Each mistake put into its screen, measured and taken back; `after` shows the page is itself again. */
export async function measureMutants(browser, urls, mutants) {
  const found = [];
  await measureProduct(browser, urls, {
    async shot(page, screen) {
      for (const { name, css, run } of mutants.filter((mutant) => mutant.screen === screen)) {
        const undo = css ? await page.evaluateHandle(restyle, css) : await page.evaluateHandle(`(${run})()`);
        const result = await page.evaluate(collect);
        await undo.evaluate((back) => back());
        found.push({ name, screen, result, after: await page.evaluate(collect) });
      }
    },
  });
  return found;
}

// 選到很長的一項時，字有沒有壓到箭頭：樣式值看不出來，所以拍箭頭那一塊，把字變透明再拍一次，兩張要一樣。
async function coveredArrows(page) {
  const covered = [];
  for (const select of await page.locator("select:visible").all()) {
    const box = await select.boundingBox();
    if (!box || box.x + box.width > page.viewportSize().width) continue;
    const { name, ellipsis } = await select.evaluate((e) => {
      const long = "Longer than any place for it ".repeat(3);
      const shown = e.querySelector(":scope > button > *");
      e.selectedOptions[0].textContent = long;
      if (shown) shown.textContent = long;
      e.style.transition = "none";
      const style = shown && getComputedStyle(shown);
      return {
        name: e.getAttribute("aria-label"),
        ellipsis: style?.textOverflow === "ellipsis" && style.overflowX !== "visible",
      };
    });
    if (!ellipsis) covered.push(`下拉選到長的一項沒有刪節號：${name}`);
    const clip = { x: box.x + box.width - 22, y: box.y + 4, width: 18, height: box.height - 8 };
    const withText = await page.screenshot({ clip });
    await select.evaluate((e) => (e.style.color = "transparent"));
    if (!withText.equals(await page.screenshot({ clip }))) covered.push(`下拉壓到箭頭：${name}`);
  }
  return covered;
}

// 知識頁目錄：把第二項與最後一項換成兩行的字，它們和上下的字之間不能比兩個單行項目之間近，下一段也算。
function crowdedContents() {
  const items = [...document.querySelectorAll(".pages__contents button")];
  const next = document.querySelector(".pages__contents + * dt");
  if (items.length < 4 || !next) return ["目錄少於四項或後面沒有下一段，量不到換行"];
  const [first, second, third] = items;
  const last = items.at(-1);
  const words = (e) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    return range.getBoundingClientRect();
  };
  const between = (above, below) => words(below).top - words(above).bottom;
  const own = items.map((item) => item.textContent);
  for (const item of items) item.textContent = "一";
  const single = between(first, second);
  const line = words(first).height;
  for (const item of [second, last])
    item.textContent = "字".repeat(Math.ceil((item.clientWidth * 1.5) / words(first).width));
  const lines = [second, last].map((item) => Math.round(words(item).height / line));
  const gaps = [between(first, second), between(second, third), between(last, next)];
  items.forEach((item, i) => (item.textContent = own[i]));
  if (lines.some((n) => n !== 2)) return [`目錄的字排成 ${lines} 行，量不到換行`];
  return gaps.filter((gap) => gap < single - 0.5).map((gap) => `目錄換行後黏在一起：${gap}，單行之間是 ${single}`);
}

/** What does not fit on each screen in English, whose words are longer, at one width. */
export async function measureEnglish(browser, urls, width) {
  const found = [];
  const view = { ...VIEW, viewport: { width, height: 900 }, locale: "en-US" };
  await measureProduct(browser, urls, {
    view,
    async shot(page, screen) {
      const misfits = [...(await page.evaluate(fits)), ...(await coveredArrows(page))];
      if (screen === "pages" && width === VIEW.viewport.width) misfits.push(...(await page.evaluate(crowdedContents)));
      for (const one of misfits) found.push(`${width} ${screen} ${one}`);
    },
  });
  return found;
}
