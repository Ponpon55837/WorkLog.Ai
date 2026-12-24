// #567: a finished report says which of its cited Sessions changed since the Agent began to read, and in which blocks.
import { startCase } from "../harness.mjs";
import { changedPageSources, changedSources } from "../truth.mjs";

const start = [
  { op: "project", project: "alpha" },
  { op: "project", project: "beta" },
  ...["a", "b", "c", "x"].map((name, minute) => ({ op: "session", name, project: "alpha", minute })),
  { op: "session", name: "d", project: "beta" },
];
const week = {
  op: "report",
  name: "week",
  project: "alpha",
  blocks: [
    ["highlights", ["a"]],
    ["risks", ["b"]],
  ],
};
const all = {
  op: "report",
  name: "all",
  blocks: [
    ["highlights", ["a"]],
    ["risks", ["d"]],
  ],
};
const correct = (session) => ({ op: "verify", session, status: "failed" });
const page = {
  op: "page",
  page: "rules",
  project: "alpha",
  sections: [
    ["Layout", "Synthetic.", ["a"]],
    ["Care", "Synthetic.", ["b"]],
  ],
};
const refused = { outcome: "refused" };
const readable = (sources, blocks) => ({ outcome: "readable", sources, blocks });

function readPage(world, name) {
  const item = world.store.listKnowledgePages().items.find((each) => each.id === world.idOf("page", name));
  const marked = item.reviewSections ?? [];
  const sources = marked.flatMap((section) => section.sources.map((source) => world.nameOf(source.sourceSessionId)));
  return readable([...new Set(sources)].sort(), marked.map((section) => section.heading));
}

export const case567 = {
  issue: 567,
  contract:
    "可呈現的報告版本要指出整理開始後內容有更新的引用來源（各一次）與實際引用它們的區塊；沒被引用的更新、只改關聯、同期新增都不算；不能呈現的報告仍拒絕。",
  /** Today a presentation has no word on its sources: any source id in it would show. The blocks go here when it has. */
  read(world, { report, page: name }) {
    if (name) return readPage(world, name);
    try {
      const told = JSON.stringify(world.store.getReportPresentation(world.idOf("report", report)));
      const sources = world.facts().sessions.filter((session) => told.includes(session.id));
      return readable(sources.map((session) => world.nameOf(session.id)).sort(), []);
    } catch (error) {
      if (error.code === "not_found") return refused;
      throw error;
    }
  },
  truth(world, { report, page: name }, facts, without) {
    if (name) {
      const { sources, headings } = changedPageSources(facts, world.idOf("page", name));
      return readable(sources.map((id) => world.nameOf(id)).sort(), headings);
    }
    const changed = changedSources(facts, world.idOf("report", report), without);
    if (!changed) return refused;
    return readable(changed.sources.map((id) => world.nameOf(id)).sort(), changed.slots);
  },
  /** A source voided and restored since: whether that counts as changed is the product's to decide. */
  undecided: (world, { report }, facts) => changedSources(facts, world.idOf("report", report))?.restored === true,
  wrong: [
    ["只有報告層的筆數，沒有區塊", ({ right }) => (right.blocks ? { ...right, blocks: [] } : right)],
    ["標出每一個區塊", ({ truth }) => truth("slot")],
    ["從存檔時間算起，漏掉整理期間的更正", ({ truth }) => truth("start")],
    ["任何更新時間都算，只改關聯也標", ({ truth }) => truth("content")],
    ["沒被引用的更新也算", ({ truth }) => truth("cited")],
    ["不能呈現的報告也回答", ({ truth }) => truth("presentable")],
    ["只處理第一個來源", ({ right }) => (right.sources ? { ...right, sources: right.sources.slice(0, 1) } : right)],
  ],
  scenarios: [
    {
      kind: "repro",
      name: "存檔後更正 a，只標引用它的區塊",
      steps: [...start, week, correct("a")],
      ask: { report: "week" },
      expected: readable(["a"], ["highlights:0"]),
    },
    {
      kind: "repro",
      name: "Agent 讀第一頁後、存檔前更正 a",
      steps: [...start, { ...week, during: [correct("a")] }],
      ask: { report: "week" },
      expected: readable(["a"], ["highlights:0"]),
    },
    {
      kind: "repro",
      name: "a 在兩個區塊、c 只在頂層清單",
      steps: [
        ...start,
        { ...week, blocks: [...week.blocks, ["nextSteps", ["a", "b"]]], listed: ["c"] },
        correct("a"),
        correct("c"),
      ],
      ask: { report: "week" },
      expected: readable(["a", "c"], ["highlights:0", "nextSteps:0"]),
    },
    {
      kind: "repro",
      name: "全專案報告引用別的專案的 d",
      steps: [...start, all, correct("d")],
      ask: { report: "all" },
      expected: readable(["d"], ["risks:0"]),
    },
    {
      kind: "repro",
      name: "重新整理後，舊版仍標出",
      steps: [...start, week, correct("a"), { ...week, name: "again" }],
      ask: { report: "week" },
      expected: readable(["a"], ["highlights:0"]),
    },
    {
      kind: "control",
      name: "重新整理後的新版",
      steps: [...start, week, correct("a"), { ...week, name: "again" }],
      ask: { report: "again" },
      expected: readable([], []),
    },
    {
      kind: "control",
      name: "與引用內容無關：只改關聯、更正沒被引用的 x、同期新增",
      steps: [
        ...start,
        week,
        { op: "link", from: "a", to: "c" },
        correct("x"),
        { op: "session", name: "new", project: "alpha", minute: 9 },
      ],
      ask: { report: "week" },
      expected: readable([], []),
    },
    {
      kind: "control",
      name: "引用的 a 已作廢",
      steps: [...start, week, { op: "void", session: "a" }],
      ask: { report: "week" },
      expected: refused,
    },
    {
      kind: "control",
      name: "引用的 a 已永久刪除",
      steps: [...start, week, { op: "delete", session: "a" }],
      ask: { report: "week" },
      expected: refused,
    },
    {
      kind: "control",
      name: "全專案報告引用的專案已暫停",
      steps: [...start, all, correct("d"), { op: "project", project: "beta", status: "paused" }],
      ask: { report: "all" },
      expected: refused,
    },
    {
      kind: "control",
      name: "對照：知識頁段落已會標出更正過的來源",
      steps: [...start, page, correct("a"), { op: "link", from: "b", to: "c" }],
      ask: { page: "alpha/rules" },
      expected: readable(["a"], ["Layout"]),
    },
  ],
};

startCase(import.meta, case567);
