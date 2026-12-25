#!/usr/bin/env node
// Checks preview.html (the product's renderer with app-window.patch) in Chromium. Exit code 1 when any check fails.
// node check.mjs <repair.css of the patched checkout> [new|current] > check.out
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const PREVIEW = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "preview.html")).href;
const VERSION = process.argv[3] ?? "new";
const SIZES = ["920x760", "720x560", "1600x1000"];
const LOCALES = ["zh-TW", "en"];
const failures = new Map();
const counts = new Map();
const requests = [];
const expect = (check, ok, detail) => {
  counts.set(check, (counts.get(check) ?? 0) + 1);
  if (!ok) failures.set(check, [...(failures.get(check) ?? []), detail]);
};

const browser = await chromium.launch();
async function open({ scenario, locale = "zh-TW", version = VERSION, tab, size = "920x760", quick = true, compare = false }) {
  const page = await browser.newPage({ viewport: { width: 1680, height: 1160 } });
  page.on("request", (request) => requests.push(request.url()));
  page.on("pageerror", (error) => expect("沒有程式錯誤", false, `${scenario}: ${error.message}`));
  const hash = new URLSearchParams({ scenario, locale, version, size, ...(tab ? { tab } : {}), ...(quick ? { quick: "1" } : {}), ...(compare ? { compare: "1" } : {}) });
  await page.goto(`${PREVIEW}#${hash}`);
  const frame = await (await page.waitForSelector("iframe")).contentFrame();
  await frame.waitForSelector("[role=tab][aria-selected=true]");
  await settle(frame);
  return { page, frame };
}
/** Until the list, the Agent or the first-run view answered: nothing in the page changes for 150 ms. */
const settle = (frame) =>
  frame.evaluate(
    () =>
      new Promise((done) => {
        let timer = setTimeout(finish, 150);
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(finish, 150);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        function finish() {
          observer.disconnect();
          done();
        }
      }),
  );
const tabsOf = (frame) => frame.$$eval("[role=tab]", (nodes) => nodes.map((node) => node.dataset.tab));
const show = async (frame, tab) => {
  await frame.click(`[role=tab][data-tab=${tab}]`);
  await settle(frame);
};

/** Everything read from one drawn page. */
function inspect() {
  const canvas = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  const rgba = (color) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top, below) => [0, 1, 2].map((i) => top[i] * top[3] + below[i] * (1 - top[3])).concat(1);
  const background = (node) => {
    const layers = [];
    for (let at = node; at; at = at.parentElement) {
      layers.push(rgba(getComputedStyle(at).backgroundColor));
      if (layers.at(-1)[3] === 1) break;
    }
    return layers.reduceRight((below, top) => over(top, below), [0, 0, 0, 1]);
  };
  const luminance = (color) =>
    [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
      const c = color[i] / 255;
      return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
  const ratio = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const app = document.getElementById("app");
  const menu = document.querySelector("[popover]");
  if (menu && !menu.matches(":popover-open")) menu.showPopover();
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode.parentElement;
    if (!walker.currentNode.data.trim() || !node.checkVisibility() || node.closest(".sr-only, :disabled, script, style")) continue;
    const style = getComputedStyle(node);
    const below = background(node);
    texts.push({ text: walker.currentNode.data.trim().slice(0, 30), size: Number.parseFloat(style.fontSize), ratio: ratio(over(rgba(style.color), below), below) });
  }
  const result = {
    wide: [document.documentElement, app, menu].filter((node) => node && node.scrollWidth > node.clientWidth).map((node) => node.id || node.tagName),
    small: texts.filter((entry) => entry.size < 13),
    faint: texts.filter((entry) => entry.ratio < 4.5),
    minimum: Math.min(...texts.map((entry) => entry.ratio)),
    unnamed: [...document.querySelectorAll("button")].filter((node) => !(node.textContent.trim() || (node.title && node.getAttribute("aria-label")))).map((node) => node.dataset.id),
    icons: [...document.querySelectorAll(".btn--icon")].length,
    bare: [...document.querySelectorAll(".page-menu button")].filter((node) => !node.querySelector("svg")).map((node) => node.dataset.id),
    dots: [...document.querySelectorAll("[data-id=page-more]")].filter((node) => node.textContent.trim() !== "").length,
    menuOutside: menu ? (({ left, right, bottom }) => left < 0 || right > innerWidth || bottom > innerHeight)(menu.getBoundingClientRect()) : false,
    frame: (({ x, y, width }) => ({ x, y, width }))(document.querySelector(".tabpanel, [role=tabpanel]:not([hidden])").getBoundingClientRect()),
    title: (({ x, y }) => ({ x, y }))((document.querySelector(".page-title") ?? document.querySelector("#app h2")).getBoundingClientRect()),
    classes: [...document.querySelectorAll("body [class]")].flatMap((node) => [...node.classList].map((name) => [name, node.localName])),
  };
  menu?.hidePopover();
  return result;
}

const controls = (frame) =>
  frame.evaluate(() => {
    const place = (node) => (({ x, y, width, height }) => [x, y, width, height].map(Math.round).join())(node.getBoundingClientRect());
    const page = [...document.querySelectorAll("#app [data-id]")].filter((node) => node.matches("button, input, select") && !node.closest("ul.list, .sources, [popover]"));
    const read = () => Object.fromEntries(page.map((node) => [node.dataset.id, place(node)]));
    const app = document.getElementById("app");
    app.scrollTop = 0;
    const top = read();
    const bar = [...document.querySelectorAll(".page-bar button:not([popover] *)")].map((node) => node.dataset.id);
    app.scrollTop = app.scrollHeight;
    const bottom = read();
    app.scrollTop = 0;
    return { top, bar, moved: bar.filter((name) => top[name] !== bottom[name]), items: document.querySelectorAll("ul.list > li, .source").length };
  });

const scenarios = await (async () => {
  const { page } = await open({ scenario: "normal" });
  const all = await page.$$eval("[name=scenario] option", (nodes) => nodes.map((node) => node.value));
  await page.close();
  return all;
})();

// 1. Every state x tab x size x language.
const classUse = new Map();
let minimum = Infinity;
let icons = 0;
function record(seen, where) {
  expect("沒有水平捲動", seen.wide.length === 0, `${where}: ${seen.wide}`);
  expect("最小字級 13", seen.small.length === 0, `${where}: ${JSON.stringify(seen.small[0])}`);
  expect("文字對比至少 4.5", seen.faint.length === 0, `${where}: ${JSON.stringify(seen.faint[0])}`);
  expect("每個圖示按鈕有 title 與 aria-label，每個按鈕有名稱", seen.unnamed.length === 0, `${where}: ${seen.unnamed}`);
  expect("選單每一項有圖示，三個點沒有文字，選單不超出視窗", seen.bare.length + seen.dots === 0 && !seen.menuOutside, `${where}: ${seen.bare} ${seen.menuOutside}`);
  minimum = Math.min(minimum, seen.minimum);
  icons += seen.icons;
  for (const [name, tag] of seen.classes) classUse.set(name, (classUse.get(name) ?? new Set()).add(tag));
}
async function sweep({ scenario, locale }) {
  const { page, frame } = await open({ scenario, locale });
  const tabs = await tabsOf(frame);
  for (const size of SIZES) {
    await page.selectOption("[name=size]", size);
    const at = await (await page.waitForSelector("iframe")).contentFrame();
    await at.waitForSelector("[role=tab][aria-selected=true]");
    let first;
    for (const tab of tabs) {
      await show(at, tab);
      const seen = await at.evaluate(inspect);
      const where = `${scenario}/${tab}/${size}/${locale}`;
      record(seen, where);
      first ??= seen;
      const still = JSON.stringify([seen.frame, seen.title]) === JSON.stringify([first.frame, first.title]);
      expect("切換分頁時標題與內容欄不動", still, `${where}: ${JSON.stringify([first.title, seen.title, first.frame, seen.frame])}`);
    }
  }
  await page.close();
}
const queue = scenarios.flatMap((scenario) => LOCALES.map((locale) => ({ scenario, locale })));
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length > 0) await sweep(queue.shift()); }));

// What opens on top of a state: plans, panels, the dialog and the answers.
const OPENED = [
  ["normal", "agent", ["preview", "apply"]],
  ["normal", "agent", ["remove"]],
  ["agents", "agent", ["preview"]],
  ["agents", "agent", ["preview-adopt"]],
  ["legacy", "status", ["legacy-disable"]],
  ["failed", "status", ["retry-start"]],
  ["normal", "diagnostics", ["export-diagnostics"]],
];
await Promise.all(OPENED.flatMap(([scenario, tab, presses]) => LOCALES.map(async (locale) => {
  const { page, frame } = await open({ scenario, tab, locale, size: "720x560" });
  for (const id of presses) {
    await frame.$eval(`[data-id="${id}"]`, (node) => node.click());
    await settle(frame);
    record(await frame.evaluate(inspect), `${scenario}/${tab}/${id}/${locale}`);
  }
  await page.close();
})));

// 2. 200 items: the page's own controls stay where they are.
for (const [few, many, tab] of [["normal", "list200", "data"], ["failed", "failed200", "status"], ["failed", "failed200", "data"], ["setupChoose", "setup200", "setup"]]) {
  for (const size of SIZES) {
    const [a, b] = await Promise.all([few, many].map(async (scenario) => {
      const { page, frame } = await open({ scenario, tab, size });
      const read = await controls(frame);
      await page.close();
      return read;
    }));
    const ids = Object.keys(a.top);
    const moved = ids.filter((name) => a.top[name] !== b.top[name]);
    expect("清單 200 筆時按鈕位置不變", b.items >= 200 && a.items < 20 && moved.length === 0, `${tab}/${size}: ${b.items} 筆，移動 ${moved}`);
    expect("捲到清單最底時列上的按鈕不動", b.bar.length > 0 && b.moved.length === 0, `${tab}/${size}: ${b.moved}`);
    if (size === SIZES[0]) process.stdout.write(`${many}/${tab}：清單 ${a.items} 對 ${b.items} 筆，比對 ${ids.length} 個控制項：${ids.join("、")}\n`);
  }
}

// 3. No function is lost: every control of the current window is in the new one, on the same tab.
const RENAMED = { "language-system": "language", "language-zh-TW": "language", "language-en": "language" };
const ids = (frame) => frame.$$eval("#app [data-id]", (nodes) => [...new Set(nodes.map((node) => node.dataset.id))]);
let compared = 0;
await Promise.all(scenarios.filter((name) => !name.endsWith("200")).map(async (scenario) => {
  const [now, next] = await Promise.all(["current", "new"].map((version) => open({ scenario, version })));
  for (const tab of await tabsOf(now.frame)) {
    await Promise.all([show(now.frame, tab), show(next.frame, tab)]);
    const [before, after] = await Promise.all([ids(now.frame), ids(next.frame)]);
    compared += before.length;
    const lost = before.filter((name) => !after.includes(RENAMED[name] ?? name));
    expect("現況的每個控制項在新版同一分頁都在", lost.length === 0, `${scenario}/${tab}: ${lost}`);
  }
  await now.page.close();
  await next.page.close();
}));

// High contrast (Windows) draws no backgrounds: the open tab must still look different from the same tab when closed.
{
  const { page, frame } = await open({ scenario: "failed", tab: "data" });
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  for (const tab of await tabsOf(frame)) {
    const drawn = [];
    for (const shown of [tab, tab === "agent" ? "data" : "agent"]) {
      await show(frame, shown);
      await page.mouse.move(0, 0);
      drawn.push((await (await frame.$(`[role=tab][data-tab=${tab}]`)).screenshot()).toString("base64"));
    }
    expect("高對比模式下看得出選取的分頁", drawn[0] !== drawn[1], tab);
  }
  await page.close();
}

// 4. The keyboard alone.
const focused = (frame) => frame.evaluate(() => document.activeElement?.dataset?.id ?? document.activeElement?.dataset?.tab);
async function tabTo(page, frame, wanted) {
  for (let presses = 0; presses < 60; presses += 1) {
    if ((await focused(frame)) === wanted) return presses;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${wanted}`);
}
async function arrowTo(page, frame, tab) {
  await frame.focus("[role=tab][aria-selected=true]");
  while ((await focused(frame)) !== tab) await page.keyboard.press("ArrowDown");
  await settle(frame);
}
async function flow(name, run) {
  // The current window has no three-dot menu and no layout for the comparison: nothing to walk there.
  if (VERSION === "current") return;
  try {
    expect(name, true);
    process.stdout.write(`${name}：${await run()}\n`);
  } catch (error) {
    expect(name, false, error.message.split("\n")[0]);
  }
}
await flow("只用鍵盤走完設定 Agent", async () => {
  const { page, frame } = await open({ scenario: "normal", quick: false });
  await arrowTo(page, frame, "agent");
  await tabTo(page, frame, "preview");
  await page.keyboard.press("Enter");
  await frame.waitForSelector("#agents-preview .diff-add");
  await tabTo(page, frame, "apply");
  await page.keyboard.press("Enter");
  await frame.waitForSelector(".result");
  const result = await frame.textContent(".result");
  await settle(frame);
  await tabTo(page, frame, "page-more");
  await page.keyboard.press("Enter");
  await tabTo(page, frame, "undo");
  await page.keyboard.press("Enter");
  await frame.waitForFunction((before) => document.querySelector(".result")?.textContent !== before && document.querySelector(".result"), result);
  const undone = await frame.textContent(".result");
  await page.close();
  return `預覽 → 套用（${result}）→ 三個點 → 復原（${undone}）`;
});
for (const compare of [false, true]) {
  await flow(compare ? "只用鍵盤走完還原（含 #568 的比較與取消）" : "只用鍵盤走完還原", async () => {
    const { page, frame } = await open({ scenario: "normal", quick: false, compare });
    await arrowTo(page, frame, "data");
    await tabTo(page, frame, "restore-item-1-run");
    const before = await frame.$eval("[data-id=restore-item-1]", (node) => node.offsetHeight);
    await page.keyboard.press("Enter");
    if (compare) {
      await frame.waitForSelector("[data-id=restore-item-1] [role=status]");
      const during = await frame.$eval("[data-id=restore-item-1]", (node) => node.offsetHeight);
      expect("#568 比較中那一列高度不變", before === during, `${before} → ${during}`);
      await page.keyboard.press("Enter");
      await frame.waitForSelector("[data-id=restore-answer]");
      const cancelled = await frame.textContent("[data-id=restore-answer]");
      await settle(frame);
      await tabTo(page, frame, "restore-item-1-run");
      await page.keyboard.press("Enter");
      await page.waitForSelector("#system[open]", { timeout: 6000 });
      const lines = (await page.textContent("#system p:nth-of-type(2)")).split("\n").slice(0, 3).join("／");
      await page.close();
      return `取消（${cancelled}）→ 再按一次 → 確認視窗（${lines}）`;
    }
    await page.waitForSelector("#system[open]");
    while ((await page.evaluate(() => document.activeElement.dataset.answer)) !== "true") await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await frame.waitForSelector("[data-id=restore-answer].success-text");
    const answer = await frame.textContent("[data-id=restore-answer]");
    await page.close();
    return `還原 → 系統確認 → ${answer}`;
  });
}

// 5. One class name, one use: one base rule in the stylesheet, one kind of element in the page.
const css = readFileSync(process.argv[2], "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[\s\S]*$/, "");
const base = [...css.matchAll(/(?:^|[},])\s*([^{}]+)\{/g)].flatMap(([, selector]) => selector.split(",").map((part) => part.trim())).filter((part) => /^\.[\w-]+$/.test(part));
const KINDS = { button: "控制項", input: "控制項", select: "控制項", textarea: "控制項", dialog: "對話框", svg: "圖示", details: "收合" };
for (const [name, tags] of classUse) {
  expect("同一個 class 只有一種用途", new Set([...tags].map((tag) => KINDS[tag] ?? "文字與版面")).size === 1, `${name}: ${[...tags]}`);
}
const named = new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map(([, name]) => name));
const shared = base.filter((name, index) => base.indexOf(name) !== index);
process.stdout.write(`樣式表 ${named.size} 個 class；基本規則寫在兩處以上的（共用宣告＋自己的）：${[...new Set(shared)].join(" ") || "無"}\n`);
process.stdout.write(`畫面上有、樣式表沒有的 class：${[...classUse.keys()].filter((name) => !named.has(name)).join(" ") || "無"}\n`);
process.stdout.write(`樣式表有、所有狀態都沒出現的 class：${[...named].filter((name) => !classUse.has(name)).join(" ") || "無"}\n`);

const outside = [...new Set(requests)].filter((url) => !/^(file|data|blob|about):/.test(url));
expect("沒有連到外部", outside.length === 0, String(outside));
await browser.close();

process.stdout.write(`最低文字對比 ${minimum.toFixed(2)}；檢查圖示按鈕 ${icons} 次；比對現況控制項 ${compared} 次\n\n`);
for (const [check, count] of counts) {
  const failed = failures.get(check) ?? [];
  process.stdout.write(`${failed.length === 0 ? "通過" : "失敗"}  ${check}（${count - failed.length}/${count}）\n`);
  for (const detail of failed.slice(0, 4)) process.stdout.write(`      ${detail}\n`);
}
process.exitCode = failures.size === 0 ? 0 : 1;
