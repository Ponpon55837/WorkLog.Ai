// #582: the command palette finds a knowledge page by its text and names the section.
import { startCase } from "../harness.mjs";
import { pagesHolding, paletteOf } from "../truth.mjs";

const SECRET = `ghp_${"Tn6Bc1Hy8Js2".repeat(3)}`;
const projects = ["alpha", "beta"].map((project) => ({ op: "project", project }));
const page = (name, sections, extra = {}) => ({ op: "page", page: name, project: "alpha", sections, ...extra });
const steps = [
  ...projects,
  page("release", [
    ["Signing", "The rotationword schedule: 簽章輪替排程, QZX."],
    ["Notes", "Plain."],
    ["Recovery", "Undo a rotationword by hand."],
  ]),
  page("release", [["Signing", "Another project's rotationword."]], { project: "beta" }),
  page("other", [["Notes", "Plain."]], { title: "Titleword guide" }),
];
/** An answer written by hand: pages in order as [name, headings, sections left], and pages left. */
const palette = (pages, morePages = 0) => ({
  pages: pages.map(([page, headings = [], more = 0]) => ({ page, headings, more })),
  morePages,
});
const finds = (kind, name, query, pages, extra = [], morePages = 0) => ({
  kind,
  name,
  steps: [...steps, ...extra],
  ask: { query },
  expected: palette(pages, morePages),
});
/** Pages `hit1`…`hitN` of one word each, saved in that order: the last is the newest. */
const hits = (count) => Array.from({ length: count }, (_, index) => page(`hit${index + 1}`, [["Notes", "capword."]]));
const newestHits = (count) => Array.from({ length: count }, (_, index) => [`alpha/hit${count - index}`, ["Notes"]]);

export const case582 = {
  issue: 582,
  contract:
    "命令選單的搜尋能以頁名、段落標題或正文找到已追蹤專案的現行知識頁，並指出命中的段落；排序為頁名命中、段落分數、更新時間；最多 5 頁、每頁 2 段，超過寫剩餘數；歷史版、已刪除、已暫停、空頁、被遮蔽的內容都不命中。",
  /** What the palette asks today, for pages; the page results go here when there are some. */
  read(world, { query, within }) {
    const { store } = world;
    if (within) {
      const [project, slug] = within.split("/");
      const result = store.getKnowledgePageContext({ projectRoot: world.rootOf(project), slug, query });
      const headings = result.match === "sections" ? result.sections.map((section) => section.heading) : [];
      return headings.length > 0 ? [{ page: within, headings }] : [];
    }
    const told = JSON.stringify([
      store.listSessionsPage({ query, pageSize: 5 }),
      store.searchKnowledge({ q: query, pageSize: 5 }),
    ]);
    const found = world.facts().knowledge_pages.filter((row) => told.includes(row.id));
    return palette(found.map((row) => [world.nameOf(row.id)]));
  },
  truth(world, { query, within }, facts, without) {
    const found = pagesHolding(facts, query, without);
    if (within)
      return found
        .map(({ id, headings }) => ({ page: world.nameOf(id), headings }))
        .filter((page) => page.page === within);
    const { pages, morePages } = paletteOf(found, without);
    return { pages: pages.map(({ id, ...page }) => ({ page: world.nameOf(id), ...page })), morePages };
  },
  /** Each changes the palette's answer; the focused read of one page is left as it is. */
  wrong: [
    ["只比對頁名與標題", ({ truth }) => truth("body")],
    ["找得到頁，沒有段落", ({ right }) => eachPage(right, () => ({ headings: [], more: 0 }))],
    ["每頁只給第一個命中", ({ right }) => eachPage(right, ({ headings }) => ({ headings: headings.slice(0, 1), more: 0 }))],
    ["同名頁只留一個", ({ right }) => ({ ...right, pages: right.pages.slice(0, 1) })],
    ["只改數字", ({ right }) => right.pages.length],
    ["只認英文", ({ right, ask }) => (/^[\x20-\x7e]+$/.test(ask.query) ? right : palette([]))],
    ["暫停的專案也列", ({ truth }) => truth("tracked")],
    ["搜到歷史版", ({ right, ask }) => (ask.query === "formerword" ? palette([["alpha/other", ["Notes"]]]) : right)],
    ["搜到遮蔽前的文字", ({ right, ask }) => (ask.query === SECRET ? palette([["alpha/keys", ["Keys"]]]) : right)],
    ["段落不限 2", ({ truth }) => truth("section cap")],
    ["頁數不限 5", ({ truth }) => truth("page cap")],
    ["不寫剩餘數", ({ right }) => ({ ...eachPage(right, () => ({ more: 0 })), morePages: 0 })],
    ["只依更新時間排", ({ truth }) => truth("order")],
    ["空頁也列", ({ truth }) => truth("empty")],
  ].map(([name, make]) => [name, (seen) => (seen.ask.within ? seen.right : make(seen))]),
  scenarios: [
    finds("repro", "英文：同頁兩段、兩個專案的同名頁", "rotationword", [
      ["beta/release", ["Signing"]],
      ["alpha/release", ["Signing", "Recovery"]],
    ]),
    finds("repro", "中文", "簽章輪替排程", [["alpha/release", ["Signing"]]]),
    finds("repro", "英文短詞", "QZX", [["alpha/release", ["Signing"]]]),
    finds("repro", "中文兩字", "輪替", [["alpha/release", ["Signing"]]]),
    finds("repro", "段落標題", "Recovery", [["alpha/release", ["Recovery"]]]),
    finds("repro", "只有頁名命中", "Titleword", [["alpha/other"]]),
    finds("repro", "剛好 5 頁：全列", "capword", newestHits(5), hits(5)),
    finds("repro", "第 6 頁只寫剩餘數", "capword", newestHits(6).slice(0, 5), hits(6), 1),
    finds("repro", "一頁 3 段：列 2 段，寫還有 1 段", "capword", [["alpha/long", ["One", "Two"], 1]], [
      page("long", [
        ["One", "capword."],
        ["Two", "capword."],
        ["Three", "capword."],
      ]),
    ]),
    finds("repro", "頁名命中排在較新的段落命中之前", "leadword", [["alpha/named"], ["alpha/body", ["Notes"]]], [
      page("named", [["Notes", "Plain."]], { title: "Leadword" }),
      page("body", [["Notes", "leadword."]]),
    ]),
    finds(
      "repro",
      "命中詞多的排在較新的之前",
      "firstword secondword",
      [
        ["alpha/both", ["Notes"]],
        ["alpha/one", ["Notes"]],
      ],
      [page("both", [["Notes", "firstword and secondword."]]), page("one", [["Notes", "firstword."]])],
    ),
    {
      kind: "control",
      name: "對照：Agent 指定專案與頁面時已找得到段落",
      steps,
      ask: { query: "rotationword", within: "alpha/release" },
      expected: [{ page: "alpha/release", headings: ["Signing", "Recovery"] }],
    },
    {
      kind: "control",
      name: "同上，中文兩字",
      steps,
      ask: { query: "輪替", within: "alpha/release" },
      expected: [{ page: "alpha/release", headings: ["Signing"] }],
    },
    finds("control", "沒有命中", "nowhereword", []),
    finds("control", "只在歷史版", "formerword", [], [
      page("other", [["Notes", "The formerword rule."]]),
      page("other", [["Notes", "Plain again."]]),
    ]),
    finds("control", "被遮蔽的內容", SECRET, [], [page("keys", [["Keys", `Never write ${SECRET} here.`]])]),
    finds("control", "已刪除的頁", "deletedword", [], [
      page("gone", [["Notes", "The deletedword rule."]]),
      { op: "deletePage", page: "alpha/gone" },
    ]),
    finds("control", "只有頁名、還沒有內容的頁不列", "vacantword", [], [
      { op: "emptyPage", page: "vacant", project: "alpha", title: "Vacantword" },
    ]),
    finds("control", "專案已暫停", "pausedword", [], [
      page("paused", [["Notes", "The pausedword rule."]], { project: "beta" }),
      { op: "project", project: "beta", status: "paused" },
    ]),
  ],
};

/** The palette's answer with each page changed. */
function eachPage(answer, change) {
  return { ...answer, pages: answer.pages.map((page) => ({ ...page, ...change(page) })) };
}

startCase(import.meta, case582);
