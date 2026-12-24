// #582: the command palette finds a knowledge page by its text and names the section.
import { startCase } from "../harness.mjs";
import { pagesHolding } from "../truth.mjs";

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
const finds = (kind, name, query, pages, extra = []) => ({
  kind,
  name,
  steps: [...steps, ...extra],
  ask: { query },
  expected: pages.map(([page, ...headings]) => ({ page, headings })),
});

export const case582 = {
  issue: 582,
  contract:
    "命令選單的搜尋能以頁名、段落標題或正文找到已追蹤專案的現行知識頁，並指出命中的段落；歷史版、已刪除、已暫停、被遮蔽的內容都不命中。",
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
    return world
      .facts()
      .knowledge_pages.filter((row) => told.includes(row.id))
      .map((row) => ({ page: world.nameOf(row.id), headings: [] }));
  },
  truth(world, { query, within }, facts, without) {
    return pagesHolding(facts, query, without)
      .map(({ id, headings }) => ({ page: world.nameOf(id), headings }))
      .filter((found) => !within || found.page === within)
      .sort((left, right) => (left.page < right.page ? -1 : 1));
  },
  wrong: [
    ["只比對頁名與標題", ({ truth }) => truth("body")],
    ["找得到頁，沒有段落", ({ right }) => right.map(({ page: name }) => ({ page: name, headings: [] }))],
    ["每頁只給第一個命中", ({ right }) => right.map((found) => ({ ...found, headings: found.headings.slice(0, 1) }))],
    ["同名頁只留一個", ({ right }) => right.slice(0, 1)],
    ["只改數字", ({ right }) => right.length],
    ["只認英文", ({ right, ask }) => (/^[\x20-\x7e]+$/.test(ask.query) ? right : [])],
    ["暫停的專案也列", ({ truth }) => truth("tracked")],
    ["搜到歷史版", ({ right, ask }) => (ask.query === "formerword" ? [{ page: "alpha/other", headings: ["Notes"] }] : right)],
    ["搜到遮蔽前的文字", ({ right, ask }) => (ask.query === SECRET ? [{ page: "alpha/keys", headings: ["Keys"] }] : right)],
  ],
  scenarios: [
    finds("repro", "英文：同頁兩段、兩個專案的同名頁", "rotationword", [
      ["alpha/release", "Signing", "Recovery"],
      ["beta/release", "Signing"],
    ]),
    finds("repro", "中文", "簽章輪替排程", [["alpha/release", "Signing"]]),
    finds("repro", "英文短詞", "QZX", [["alpha/release", "Signing"]]),
    finds("repro", "中文兩字", "輪替", [["alpha/release", "Signing"]]),
    finds("repro", "段落標題", "Recovery", [["alpha/release", "Recovery"]]),
    finds("repro", "只有頁名命中", "Titleword", [["alpha/other"]]),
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
    finds("control", "專案已暫停", "pausedword", [], [
      page("paused", [["Notes", "The pausedword rule."]], { project: "beta" }),
      { op: "project", project: "beta", status: "paused" },
    ]),
  ],
};

startCase(import.meta, case582);
