// #571: before a Session is voided, the pages and reports that cite it can be named.
import assert from "node:assert/strict";
import { startCase } from "../harness.mjs";
import { impactOf } from "../truth.mjs";

const start = [
  { op: "project", project: "alpha" },
  { op: "project", project: "beta" },
  ...["a", "b", "c"].map((name, minute) => ({ op: "session", name, project: "alpha", minute })),
  { op: "session", name: "d", project: "beta" },
];
const page = (name, ...sections) => ({
  op: "page",
  page: name,
  project: "alpha",
  sections: sections.map(([heading, sources]) => [heading, "Synthetic.", sources]),
});
const report = (name, sources, extra = { project: "alpha" }) => ({
  op: "report",
  name,
  blocks: [["highlights", sources]],
  ...extra,
});

function reportShows(world, id) {
  try {
    world.store.getReportPresentation(id);
    return true;
  } catch (error) {
    if (error.code === "not_found") return false;
    throw error;
  }
}

/** Runs `read` while every statement that names `table` fails: a read that could not finish. */
function whileFailing(db, table, read) {
  const injected = new Error("Injected read failure.");
  const prepare = db.prepare;
  db.prepare = function (sql) {
    if (sql.includes(table)) throw injected;
    return prepare.call(this, sql);
  };
  try {
    return read();
  } catch (error) {
    if (error === injected) return { outcome: "failed" };
    throw error;
  } finally {
    delete db.prepare;
  }
}

export const case571 = {
  issue: 571,
  contract:
    "作廢一筆 Session 之前，讀得到現行版直接引用它的知識頁（同頁一次、附章節）與目前可呈現而作廢後會失效的現行報告；無法呈現的報告不帶出。",
  /** Today no read answers for a Session; these are the ones that take its id. The preview goes here when there is one. */
  read(world, { session, failing, again }) {
    const id = world.idOf("session", session) ?? session;
    const facts = world.facts();
    const look = () => {
      const detail = world.store.getSessionDetail(id);
      if (!detail) return { outcome: "not found" };
      const told = JSON.stringify([detail, world.store.getRelatedWork(id)]);
      const named = (rows) => rows.filter((row) => told.includes(row.id)).map((row) => world.nameOf(row.id));
      return {
        outcome: "impact",
        complete: true,
        pages: named(facts.knowledge_pages).map((name) => ({ page: name, headings: [] })),
        reports: named(facts.report_summaries),
      };
    };
    if (failing) return whileFailing(world.store.databaseHandle, failing, look);
    if (!again) return look();
    const { outcome, duplicate } = world.store.setSessionVoid({ sessionId: id, voided: true, reason: "Synthetic." });
    return { preview: look(), voidAgain: { outcome, duplicate } };
  },
  /** An unfinished answer claims no count, so only that it is unfinished is judged. */
  judged: (answer) => (answer.complete === false ? { outcome: answer.outcome, complete: false } : answer),
  truth(world, { session, failing }, facts, without) {
    if (failing) return { outcome: "impact", complete: false };
    const impact = impactOf(facts, world.idOf("session", session) ?? session, without);
    if (!impact) return { outcome: "not found" };
    return {
      outcome: "impact",
      complete: true,
      pages: impact.pages
        .map(({ id, headings }) => ({ page: world.nameOf(id), headings }))
        .sort((left, right) => (left.page < right.page ? -1 : 1)),
      reports: impact.reports.map((id) => world.nameOf(id)).sort(),
    };
  },
  /** A Session voided already: whether it still has an impact to tell is the product's to decide. */
  undecided(world, { session }, facts) {
    const id = world.idOf("session", session);
    return facts.sessions.some((row) => row.id === id && row.voided_at !== null);
  },
  /** Voids the Session: the pages newly marked for it and the current reports that stop showing are those foretold. */
  confirm(world, { session }, expected) {
    if (expected.outcome !== "impact" || !expected.complete) return;
    const { store } = world;
    const reports = () =>
      store
        .listReportSummaries()
        .summaries.filter((item) => item.isCurrent && reportShows(world, item.id))
        .map((item) => world.nameOf(item.id));
    const before = reports();
    world.apply({ op: "void", session });
    const after = reports();
    const pages = store.listKnowledgePages().items.flatMap((item) => {
      const headings = (item.reviewSections ?? [])
        .filter(({ sources }) => sources.some(({ reasons }) => reasons.includes("source_voided_after_save")))
        .map(({ heading }) => heading);
      return headings.length > 0 ? [{ page: world.nameOf(item.id), headings }] : [];
    });
    assert.deepEqual(
      {
        pages: pages.sort((left, right) => (left.page < right.page ? -1 : 1)),
        reports: before.filter((name) => !after.includes(name)).sort(),
      },
      { pages: expected.pages, reports: expected.reports },
      "What voiding changed is not what was foretold.",
    );
  },
  wrong: [
    ...[
      ["只列知識頁，漏了報告", ({ right }) => (right.reports ? { ...right, reports: [] } : right)],
      ["只給數量，沒有名單", ({ right }) => ({ ...right, pages: right.pages?.length, reports: right.reports?.length })],
      [
        "依引用次數列：同一頁兩次",
        ({ right }) => ({
          ...right,
          pages: right.pages?.flatMap(({ page: name, headings }) =>
            headings.map((heading) => ({ page: name, headings: [heading] })),
          ),
        }),
      ],
      ["只處理第一筆", ({ right }) => ({ ...right, pages: right.pages?.slice(0, 1) })],
      ["列出已被取代的報告版本", ({ truth }) => truth("current")],
      ["帶出本來就不能呈現的報告", ({ truth }) => truth("presentable")],
      [
        "不存在的 Session 答成零項",
        ({ right }) => (right.pages ? right : { outcome: "impact", complete: true, pages: [], reports: [] }),
      ],
    ].map(([name, make]) => [name, (seen) => (seen.right.complete === false ? seen.right : make(seen))]),
    [
      "沒查完卻回 0",
      ({ right }) => (right.complete === false ? { outcome: "impact", complete: true, pages: [], reports: [] } : right),
    ],
  ],
  scenarios: [
    {
      kind: "repro",
      name: "知識頁段落與報告引用 a",
      steps: [
        ...start,
        page("rules", ["Layout", ["a", "b"]], ["Scope", ["a"]], ["Care", ["b"]]),
        page("setup", ["Install", ["a"]]),
        page("other", ["Layout", ["b"]]),
        report("week", ["a", "b"]),
      ],
      ask: { session: "a" },
      expected: {
        outcome: "impact",
        complete: true,
        pages: [
          { page: "alpha/rules", headings: ["Layout", "Scope"] },
          { page: "alpha/setup", headings: ["Install"] },
        ],
        reports: ["week"],
      },
    },
    {
      kind: "repro",
      name: "屬於別的專案的 Session，由全專案報告引用",
      steps: [...start, page("rules", ["Layout", ["a"]]), report("week", ["a"]), report("all", ["a", "d"], {})],
      ask: { session: "d" },
      expected: { outcome: "impact", complete: true, pages: [], reports: ["all"] },
    },
    {
      kind: "repro",
      name: "來源更新過、已經需要核對的頁仍要列出",
      steps: [...start, page("rules", ["Layout", ["a"]]), { op: "verify", session: "a", status: "failed" }],
      ask: { session: "a" },
      expected: { outcome: "impact", complete: true, pages: [{ page: "alpha/rules", headings: ["Layout"] }], reports: [] },
    },
    {
      kind: "repro",
      name: "同一頁三段都引用 a，只算一頁",
      steps: [...start, page("rules", ["One", ["a"]], ["Two", ["a"]], ["Three", ["a", "b"]])],
      ask: { session: "a" },
      expected: {
        outcome: "impact",
        complete: true,
        pages: [{ page: "alpha/rules", headings: ["One", "Two", "Three"] }],
        reports: [],
      },
    },
    {
      kind: "repro",
      name: "報告讀取失敗：不得當成查完",
      steps: [...start, report("week", ["a"])],
      ask: { session: "a", failing: "report_summaries" },
      expected: { outcome: "impact", complete: false },
    },
    {
      kind: "record",
      name: "已作廢的 a 再問一次、再作廢一次",
      steps: [...start, page("rules", ["Layout", ["a"]]), report("week", ["a"]), { op: "void", session: "a" }],
      ask: { session: "a", again: true },
    },
    {
      kind: "control",
      name: "沒有人引用 c",
      steps: [...start, page("rules", ["Layout", ["a"]]), report("week", ["a", "b"])],
      ask: { session: "c" },
      expected: { outcome: "impact", complete: true, pages: [], reports: [] },
    },
    {
      kind: "control",
      name: "只有舊版頁面與被取代的報告引用 a",
      steps: [
        ...start,
        page("rules", ["Layout", ["a"]]),
        page("rules", ["Layout", ["b"]]),
        report("first", ["a"]),
        report("second", ["b"]),
      ],
      ask: { session: "a" },
      expected: { outcome: "impact", complete: true, pages: [], reports: [] },
    },
    {
      kind: "control",
      name: "引用 a 的報告已因 c 作廢而不能呈現",
      steps: [...start, report("week", ["a", "c"]), { op: "void", session: "c" }],
      ask: { session: "a" },
      expected: { outcome: "impact", complete: true, pages: [], reports: [] },
    },
    {
      kind: "control",
      name: "a 的專案已暫停，不能作廢",
      steps: [...start, page("rules", ["Layout", ["a"]]), { op: "project", project: "alpha", status: "paused" }],
      ask: { session: "a" },
      expected: { outcome: "not found" },
    },
    {
      kind: "control",
      name: "不存在的 Session",
      steps: start,
      ask: { session: "missing" },
      expected: { outcome: "not found" },
    },
  ],
};

startCase(import.meta, case571);
