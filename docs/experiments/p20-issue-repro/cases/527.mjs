// #527: a Session is found by what it says it did not verify.
import { startCase } from "../harness.mjs";
import { sessionsHolding } from "../truth.mjs";

const projects = ["alpha", "beta"].map((project) => ({ op: "project", project }));
const session = (name, extra) => ({ op: "session", name, project: "alpha", ...extra });
/** A made-up token in the shape the product masks. */
const SECRET = `ghp_${"Zq7Rk2Wm9Tx4".repeat(3)}`;
const steps = [
  ...projects,
  session("a", { gaps: ["WaylandFractionalScale was not tried", "分數縮放尚未驗證", "HDR"] }),
  session("b", {
    minute: 1,
    gaps: ["WaylandFractionalScale", "分數縮放", "HDR"],
    checked: ["WaylandFractionalScale", "分數縮放", "HDR"],
  }),
  session("c", { minute: 2, checked: ["WaylandFractionalScale passed", "分數縮放通過", "HDR passed"] }),
  session("plain", { minute: 3 }),
];
/** work_search, work_recall, GET /api/search, and the text search of the Session list that the command palette asks. */
const both = (...names) => ({ search: names, recall: names, rest: names, list: names });
/** A hit that the title and a gap both explain says it is the gap, and quotes it. */
const BY_GAP = { field: "gaps", quoted: true };
const GAP = "was not tried";
const finds = (kind, name, query, names, extra = []) => ({
  kind,
  name,
  steps: [...steps, ...extra],
  ask: { query },
  expected: both(...names),
});

export const case527 = {
  issue: 527,
  contract:
    "只寫在 verification.gaps 的詞，work_search、work_recall 與 REST 搜尋都找得到那筆 Session，且只列一次；遮蔽、作廢、清空、未追蹤的內容都找不到。",
  read(world, { query, label }) {
    const found = world.store.searchForAgent(query);
    const recalled = world.store.recall({ q: query, limit: 20 });
    const recalledSessions = recalled.hits.filter((hit) => hit.type === "session");
    const told = (hit) => ({ field: [hit?.matchedIn].flat()[0], quoted: Boolean(hit?.excerpt?.includes(GAP)) });
    return {
      ...(label ? { label: { search: told(found.hits[0]), recall: told(recalledSessions[0]) } } : {}),
      list: world.store
        .listSessionsPage({ query, trackedOnly: true, pageSize: 50 })
        .items.map((item) => world.nameOf(item.id))
        .sort(),
      search: found.hits.map((hit) => world.nameOf(hit.session.id)).sort(),
      recall: recalledSessions.map((hit) => world.nameOf(hit.id)).sort(),
      rest: world.store
        .search(query)
        .map((hit) => world.nameOf(hit.session.id))
        .sort(),
    };
  },
  truth(world, { query, label }, facts, without) {
    const names = sessionsHolding(facts, query, without)
      .map((id) => world.nameOf(id))
      .sort();
    return { ...(label ? { label: { search: BY_GAP, recall: BY_GAP } } : {}), ...both(...names) };
  },
  wrong: [
    ["只修 work_search", ({ right, truth }) => ({ ...truth("gaps"), search: right.search })],
    ["兩個 Agent 工具修了，REST 搜尋沒修", ({ right, truth }) => ({ ...right, rest: truth("gaps").rest })],
    [
      "兩欄都有時列兩次",
      ({ right }) => ({ ...right, ...both(...right.search.flatMap((name) => (name === "b" ? [name, name] : [name]))) }),
    ],
    ["清單文字搜尋沒修", ({ right, truth }) => ({ ...right, list: truth("gaps").list })],
    [
      "標題也命中時標成標題",
      ({ right }) =>
        right.label ? { ...right, label: { ...right.label, search: { field: "title", quoted: false } } } : right,
    ],
    ["只認英文", ({ right, truth, ask }) => (/^[\x20-\x7e]+$/.test(ask.query) ? right : truth("gaps"))],
    ["短詞略過", ({ right, truth, ask }) => (ask.query.length > 3 ? right : truth("gaps"))],
    ["已作廢的也列", ({ truth }) => truth("voided")],
    ["未追蹤的也列", ({ truth }) => truth("tracked")],
    ["用遮蔽前的文字建索引", ({ right, ask }) => (ask.query === SECRET ? both("secret") : right)],
    ["清空後舊詞仍在", ({ right, ask }) => (ask.query === "clearedgapword" ? both("cleared") : right)],
  ],
  scenarios: [
    finds("repro", "英文", "WaylandFractionalScale", ["a", "b", "c"]),
    finds("repro", "中文", "分數縮放", ["a", "b", "c"]),
    finds("repro", "英文短詞", "HDR", ["a", "b", "c"]),
    finds("repro", "中文兩字", "縮放", ["a", "b", "c"]),
    finds("repro", "事後補上的缺口", "lategapword", ["plain"], [
      { op: "verify", session: "plain", status: "passed", gaps: ["lategapword"] },
    ]),
    {
      kind: "repro",
      name: "標題與缺口都命中：只列一次，標示 gaps 並引用缺口",
      steps: [...steps, session("t", { title: "titlegapword", gaps: [`titlegapword ${GAP} on Wayland`] })],
      ask: { query: "titlegapword", label: true },
      expected: { label: { search: BY_GAP, recall: BY_GAP }, ...both("t") },
    },
    finds("control", "同樣的詞寫在工作摘要就找得到", "canaryword", ["d"], [session("d", { checked: ["canaryword"] })]),
    finds("control", "同上，中文兩字", "金絲", ["d"], [session("d", { checked: ["金絲雀"] })]),
    finds("control", "沒有人寫過的詞", "nowhereword", []),
    finds("control", "被遮蔽的內容", SECRET, [], [session("secret", { gaps: [`Not tried with ${SECRET}`] })]),
    finds("control", "已作廢", "voidedgapword", [], [
      session("gone", { gaps: ["voidedgapword"] }),
      { op: "void", session: "gone" },
    ]),
    finds("control", "清空缺口", "clearedgapword", [], [
      session("cleared", { gaps: ["clearedgapword"] }),
      { op: "verify", session: "cleared", status: "passed", gaps: [] },
    ]),
    finds("control", "專案已暫停", "pausedgapword", [], [
      session("d", { project: "beta", gaps: ["pausedgapword"] }),
      { op: "project", project: "beta", status: "paused" },
    ]),
  ],
};

startCase(import.meta, case527);
