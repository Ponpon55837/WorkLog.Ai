// #638: the evidence search of a report finds every event of its Sessions, not only the first of each.
import { startCase } from "../harness.mjs";
import { eventsHolding, previewEvents } from "../truth.mjs";
import { REPORT_DAY } from "../world.mjs";

const RANGE = { from: "2026-09-07", to: "2026-09-13" };
const SECRET = `ghp_${"Lm3Vx8Kd5Pq1".repeat(3)}`;
const projects = ["alpha", "beta"].map((project) => ({ op: "project", project }));
const session = (name, events, extra = {}) => ({ op: "session", name, project: "alpha", events, ...extra });
const steps = [
  ...projects,
  session("a", [
    ["note", "initial setup marker"],
    ["verification", "canary matrix retry"],
    ["verification", "canary matrix again"],
    ["verification", "金絲雀重試"],
    ["note", "HDR"],
  ]),
  session("b", [["verification", "canary matrix first"]], { minute: 1 }),
  session("quiet", undefined, { minute: 2 }),
];
const event = (session, text, of) => ({ session, text, ...(of > 1 ? { of } : {}) });
/** Without a search word: one event per Session, and "1 of N" when it has more. */
const shows = (kind, name, sessions, expected) => ({
  kind,
  name,
  steps: [...projects, ...sessions],
  ask: { preview: true },
  expected: everywhere(...expected),
});

/** The events an answer names, by their text; the three reads must agree. */
const everywhere = (...texts) => ({ report: texts, exported: texts, agent: texts });
const finds = (kind, name, query, texts, extra = []) => ({
  kind,
  name,
  steps: [...steps, ...extra],
  ask: { query },
  expected: everywhere(...texts),
});

/** A preview is sorted by its Session, a found event by its text. */
function bySession(left, right) {
  const [a, b] = [left.session ?? left, right.session ?? right];
  return a < b ? -1 : a > b ? 1 : 0;
}

export const case638 = {
  issue: 638,
  contract:
    "報告來源證據的搜尋，對期間內每筆 Session 的每個驗證、備註、收尾事件都比對，命中保留原事件 ID；報告頁、匯出與 Agent 讀取的成員相同。",
  read(world, { query, preview }) {
    const events = new Map(world.facts().work_events.map((event) => [event.id, event.summary]));
    const texts = (evidence) =>
      evidence
        .filter((item) => item.kind === "event")
        .map((item) => {
          const text = events.get(item.reference) ?? `not an event id: ${item.reference}`;
          // Today no read says how many a Session has; the count goes here when one does.
          return preview ? event(world.nameOf(item.sessionId), text, item.eventCount) : text;
        })
        .sort(bySession);
    const ask = {
      period: "week",
      date: REPORT_DAY,
      timeZone: "UTC",
      projectId: world.idOf("project", "alpha"),
      ...(preview ? {} : { evidenceQuery: query }),
    };
    const paged = [];
    for (let evidencePage = 1, more = true; more; evidencePage += 1) {
      const { evidence, evidencePageInfo } = world.store.getReport({ ...ask, evidencePage, evidencePageSize: 2 });
      paged.push(...evidence);
      more = evidencePageInfo.page < evidencePageInfo.totalPages;
    }
    const exported = JSON.parse(world.store.exportReport({ ...ask, format: "json" }).content);
    const agent = [];
    for (let cursor; ;) {
      const page = world.store.getReportSources({ ...ask, limit: 2, ...(cursor ? { cursor } : {}) });
      agent.push(...page.sources.flatMap((source) => source.evidence));
      cursor = page.completeness.nextCursor;
      if (!cursor) break;
    }
    return { report: texts(paged), exported: texts(exported.evidence), agent: texts(agent) };
  },
  truth(world, { query, preview }, facts, without) {
    const texts = new Map(facts.work_events.map((event) => [event.id, event.summary]));
    const projectId = world.idOf("project", "alpha");
    if (preview)
      return everywhere(
        ...previewEvents(facts, { projectId, ...RANGE }, without)
          .map(({ sessionId, eventId, of }) => event(world.nameOf(sessionId), texts.get(eventId), of))
          .sort(bySession),
      );
    return everywhere(
      ...eventsHolding(facts, { projectId, ...RANGE, query }, without)
        .map((id) => texts.get(id))
        .sort(),
    );
  },
  wrong: [
    ...[
      ["改取每筆最後一個事件", ({ truth }) => truth("earlier events")],
      ["每筆 Session 只回一個命中", ({ right }) => everywhere(...right.report.filter((text) => !text.endsWith("again")))],
      ["畫面修了，匯出沒修", ({ right, truth }) => ({ ...right, exported: truth("later events").exported })],
      ["只處理第一頁", ({ right }) => ({ ...right, report: right.report.slice(0, 2) })],
      ["只改數字，不給事件", ({ right }) => ({ ...right, report: right.report.length })],
      ["收進另一專案", ({ truth }) => truth("project")],
      ["收進已作廢的", ({ truth }) => truth("voided")],
      ["搜尋遮蔽前的文字", ({ right, ask }) => (ask.query === SECRET ? everywhere("masked") : right)],
      ["只比對事件內文，不看標題", ({ truth }) => truth("summary only")],
    ].map(([name, make]) => [name, (seen) => (seen.ask.preview ? seen.right : make(seen))]),
    ...[
      ["預覽取每筆第一個事件", ({ truth }) => truth("preview first")],
      ["預覽取最新一筆，不分類型", ({ truth }) => truth("preview latest")],
      ["伺服器事件一起排", ({ truth }) => truth("preview server")],
      ["沒寫共 N", ({ right }) => everywhere(...right.report.map(({ session, text }) => ({ session, text })))],
      ["只有一筆也寫共 1", ({ right }) => everywhere(...right.report.map((item) => ({ of: 1, ...item })))],
    ].map(([name, make]) => [name, (seen) => (seen.ask.preview ? make(seen) : seen.right)]),
  ],
  scenarios: [
    finds("repro", "英文：後面的驗證事件，同一 Session 有兩筆", "canary matrix", [
      "canary matrix again",
      "canary matrix first",
      "canary matrix retry",
    ]),
    finds("repro", "中文", "金絲雀重試", ["金絲雀重試"]),
    finds("repro", "英文短詞", "HDR", ["HDR"]),
    finds("repro", "中文兩字", "重試", ["金絲雀重試"]),
    finds("repro", "搜尋字命中 Session 標題：列出它全部事件", "titlehit", ["first entry", "second entry"], [
      session("m", [["note", "first entry"], ["note", "second entry"]], { title: "About titlehit" }),
    ]),
    shows(
      "repro",
      "預覽：驗證優先於較新的備註",
      [session("p", [["note", "start"], ["verification", "checked"], ["note", "later"]])],
      [event("p", "checked", 3)],
    ),
    shows(
      "repro",
      "預覽：兩個驗證取較新",
      [session("p", [["verification", "old run"], ["verification", "new run"]])],
      [event("p", "new run", 2)],
    ),
    shows(
      "repro",
      "預覽：較新的伺服器事件不當預覽，但計入 N",
      [session("p", [["note", "agent note"]]), { op: "retitle", session: "p", title: "Renamed" }],
      [event("p", "agent note", 2)],
    ),
    shows(
      "control",
      "預覽：只有一筆事件不寫共 N，沒有事件的 Session 沒有事件項",
      [session("p", [["note", "only"]]), session("quiet", undefined, { minute: 1 })],
      [event("p", "only", 1)],
    ),
    finds("control", "第一個事件", "initial setup marker", ["initial setup marker"]),
    finds("control", "沒有命中", "nowhereword", []),
    finds("control", "被遮蔽的內容", SECRET, [], [session("secret", [["note", `Used ${SECRET}`]])]),
    finds("control", "已作廢的 Session", "voided marker", [], [
      session("gone", [["note", "voided marker"]]),
      { op: "void", session: "gone" },
    ]),
    finds("control", "其他專案有相同的詞", "foreign marker", ["foreign marker here"], [
      session("mine", [["note", "foreign marker here"]]),
      session("theirs", [["note", "foreign marker there"]], { project: "beta" }),
    ]),
    finds("control", "期間外", "earlier marker", [], [
      session("before", [["note", "earlier marker"]], { day: "2026-08-20" }),
    ]),
  ],
};

startCase(import.meta, case638);
