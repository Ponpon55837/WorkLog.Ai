import { describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { entryComputer, tick, workSummary, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

/** What each list of a person and of an Agent answers to a search, counted. */
async function found(c: EntryComputer, search: string): Promise<Record<string, number>> {
  const q = encodeURIComponent(search);
  const projectRoot = c.root;
  const day = "period=day&date=2030-01-01";
  const rest = {
    works: `/sessions?q=${q}`,
    decisions: `/session-decisions?status=all&q=${q}`,
    "next steps": `/outstanding-items?status=pending&q=${q}`,
    knowledge: `/knowledge?${c.project}&q=${q}`,
    threads: `/threads?q=${q}`,
  };
  const agent = {
    works: ["work_list_sessions", { projectRoot, q: search }],
    decisions: ["work_list_decisions", { projectRoot, q: search }],
    "next steps": ["work_list_outstanding_items", { projectRoot, q: search }],
    knowledge: ["work_search_knowledge", { projectRoot, query: search }],
  } as const;
  const counts: Record<string, number> = {};
  for (const [list, path] of Object.entries(rest)) counts[`REST ${list}`] = (await c.person("GET", path)).items.length;
  for (const [list, [operation, input]] of Object.entries(agent)) {
    counts[`Agent ${list}`] = (await c.agent(operation, input)).items.length;
  }
  const listed = await c.person("GET", `/reports/lists/evidence?${day}&evidenceQuery=${q}`);
  counts["REST evidence"] = listed.items.flatMap(({ evidence }: Answered) => evidence).length;
  const report = { projectRoot, period: "day", date: "2030-01-01", view: "full", evidenceQuery: search };
  counts["Agent evidence"] = (await c.agent("work_get_report", report)).evidence.length;
  return counts;
}

describe("a piece of a text, pasted into every search of a person and of an Agent", () => {
  it.each([
    ["a capital beyond ASCII", "Überprüfung der ÄNDERUNG", "der ÄNDERUNG"],
    ["a word cut before its end", "ΝΕΟΣ ΔΡΟΜΟΣΑ", "ΝΕΟΣ ΔΡΟΜΟΣ"],
    ["a quote cut from its pair", 'set id="main door" on it', 'set id="main'],
    ["words from two places", "repair the north gate", "gate repair"],
    ["a phrase not finished", "repair the north gate", '"north ga'],
    ["a plain digit for a wide one", "修好 閘門２號 的門軸", "閘門2號"],
    ["a wide digit for a plain one", "修好 閘門2號 的門軸", "閘門２號"],
    ["plain brackets for wide ones", "週報（二）初稿", "(二)"],
    ["wide quotes, a wide comma and a wide space", "set＂main　door＂，then［on］", "＂main　door＂，th"],
  ])("finds it with %s", async (_name, text, piece) => {
    const c = await entryComputer();
    const first = await c.finalize("first", {
      title: text,
      ...workSummary({ decisions: [text], nextSteps: [text] }),
    });
    tick();
    const second = await c.finalize("second");
    await c.agent("work_link_sessions", { sessionId: second, relatedSessionId: first, relation: "continues" });
    await c.agent("work_record_knowledge", {
      projectRoot: c.root,
      idempotencyKey: "known",
      kind: "gotcha",
      title: "Known",
      body: "Synthetic.",
      references: [text],
    });
    const unbuilt = await found(c, piece);
    buildProjections(c.store);
    for (const counts of [unbuilt, await found(c, piece)]) {
      expect(Object.entries(counts).filter(([, count]) => count === 0)).toEqual([]);
    }
    expect(Object.entries(await found(c, "elsewhere")).filter(([, count]) => count > 0)).toEqual([]);
  });
});

it("cuts a search hit's excerpt around the word, whatever the case of its letters", async () => {
  const c = await entryComputer();
  await c.finalize("long", { title: "ΔΡΟΜΟΣ", summary: `${"filler ".repeat(40)}ΔΡΟΜΟΣ ${"filler ".repeat(40)}` });
  buildProjections(c.store);
  const { hits } = await c.agent("work_search", { projectRoot: c.root, q: "δρομος" });
  expect(hits[0].excerpt).toContain("ΔΡΟΜΟΣ");
});

it("cuts a search hit's excerpt around the word, whatever the width of its letters", async () => {
  const c = await entryComputer();
  await c.finalize("long", { title: "Gate", summary: `${"filler ".repeat(80)}ｖａｌｖｅ２ ${"filler ".repeat(80)}` });
  buildProjections(c.store);
  const { hits } = await c.agent("work_search", { projectRoot: c.root, q: "valve2" });
  expect(hits[0].excerpt).toContain("ｖａｌｖｅ２");
  const person = await c.person("GET", `/search?${c.project}&q=valve2`);
  expect(person.hits[0].excerpt).toContain("ｖａｌｖｅ２");
});

it("finds a changed file by its name in either width", async () => {
  const c = await entryComputer();
  await c.finalize("files", { changedFiles: ["docs/草稿（二）.md", "src/other.ts"] });
  buildProjections(c.store);
  for (const q of ["(二)", "（二）"]) {
    const { items } = await c.person("GET", `/insights/hotspots?from=2020-01-01&q=${encodeURIComponent(q)}`);
    expect(items.map(({ path }: Answered) => path)).toEqual(["docs/草稿（二）.md"]);
  }
});

it("gives a task the part of a page that holds a word of it, whatever the case of its letters", async () => {
  const c = await entryComputer();
  const source = await c.finalize("source");
  const page = { projectRoot: c.root, slug: "architecture" };
  c.store.requestKnowledgePageUpdate(page);
  const content = `${"filler ".repeat(400)}ΔΡΟΜΟΣΑ ${"filler ".repeat(400)}`;
  c.store.saveKnowledgePage({
    ...page,
    idempotencyKey: "page",
    sections: [{ heading: "Parts", content, sourceSessionIds: [source] }],
  });
  const { relevant } = await c.agent("work_get_context", { projectRoot: c.root, task: "ΔΡΟΜΟΣ" });
  expect(relevant.knowledgePages[0].sections[0].content).toContain("ΔΡΟΜΟΣΑ");
});

it("gives a task the same part of a page whatever the width of its characters", async () => {
  const c = await entryComputer();
  const source = await c.finalize("source");
  const page = { projectRoot: c.root, slug: "architecture" };
  const content = `${"filler ".repeat(400)}Gate A-1 ${"filler ".repeat(400)}`;
  c.store.requestKnowledgePageUpdate(page);
  c.store.saveKnowledgePage({
    ...page,
    idempotencyKey: "page",
    sections: [{ heading: "Parts", content, sourceSessionIds: [source] }],
  });
  const context = (task: string) => c.agent("work_get_context", { projectRoot: c.root, task });
  const [plain, wide] = await Promise.all([context("A-1"), context("Ａ－１")]);
  expect(wide.relevant.knowledgePages).toEqual(plain.relevant.knowledgePages);
  expect(wide.relevant.knowledgePages[0].sections[0].content).toContain("Gate A-1");
});
