// Where two of the merged changes meet: a version that cannot be read, one instant on two computers, both ends of a link,
// and the words of a search.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildProjections } from "../../helpers/build-projections.js";
import {
  editSession,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../../helpers/entry-computer.js";
import { both, bring, KINDS, kinds, LATE, STEP } from "./kinds.js";

const TABLES: Record<string, string> = {
  work: "sessions",
  knowledge: "knowledge",
  item: "outstanding_items",
  decision: "session_decisions",
  page: "knowledge_pages",
};

describe.each(KINDS)("a %s record whose version cannot be read", (name, kind) => {
  it.each(["here", "there"])("loses no words of the person when it is damaged %s", async (damaged) => {
    const [here, there] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = await kind.make(here);
    await bring(here, there, "stream");
    const [tab, key] = [await kind.open(here, id), randomUUID()];
    await kind.save(here, id, tab, key);
    tick();
    await kind.change(there, id);
    const { databaseHandle } = (damaged === "here" ? here : there).store;
    databaseHandle.prepare(`UPDATE ${TABLES[name]} SET vv = '{"later":{"n":1}}' WHERE id = ?`).run(id);
    expect((await bring(there, here, "stream", "local")).includes(id)).toBe(!kind.joins);
    const stands = both(kind.joins ? kind.changed : kind.saved);
    expect(await kind.read(here, id)).toEqual(stands);
    await kind.save(here, id, tab, key);
    expect(await kind.read(here, id)).toEqual(stands);
    if (kind.history) {
      const readable = [await kind.open(here, id), await kind.history(here, id)];
      expect(JSON.stringify(readable)).toContain(LATE);
    }
  });
});

// P4-2: `parseStoredSections` takes any JSON for a list, so one damaged cell stops every read that passes the page.
it.fails("P4-2: one page whose sections are no list leaves the other reads of the project standing", async () => {
  const c = await entryComputer();
  const id = await kinds.page.make(c);
  c.store.databaseHandle.prepare("UPDATE knowledge_pages SET sections_json = '{}' WHERE id = ?").run(id);
  expect((await c.file()).tables.sessions).toHaveLength(1);
  expect((await c.agent("work_get_context", { projectRoot: c.root })).recentSessions).toHaveLength(1);
});

it("an item a person closed there stays theirs where a later list here only left it out", async () => {
  const [here, there] = [await entryComputer(), await entryComputer({ tracked: false })];
  const id = await kinds.item.make(here);
  await bring(here, there, "bundle");
  await kinds.item.save(there, id, await kinds.item.open(there, id), "press");
  tick();
  const [session] = (await here.person("GET", "/sessions")).items;
  await editSession(here, session.id, { workSummary: { nextSteps: [] } });
  expect(await bring(there, here, "bundle")).toEqual([]);
  await editSession(here, session.id, { workSummary: { nextSteps: [STEP] } });
  await bring(here, there, "bundle");
  const stands = { status: "not_needed", closedBy: "user" };
  for (const c of [here, there]) expect(await kinds.item.open(c, id)).toMatchObject(stands);
});

it("a page saved in one instant on two computers has one text on both, both texts kept, and refuses the old tab", async () => {
  const [here, there] = [await entryComputer(), await entryComputer({ tracked: false })];
  const id = await kinds.page.make(here);
  await bring(here, there, "bundle");
  const tab = await kinds.page.open(here, id);
  await kinds.page.save(here, id, tab, "");
  await kinds.page.change(there, id);
  await bring(there, here, "bundle");
  await bring(here, there, "bundle");
  const [first, second] = [await kinds.page.read(here, id), await kinds.page.read(there, id)];
  expect(second).toEqual(first);
  expect(first.agent).toBe(first.person);
  for (const computer of [here, there]) {
    const texts = JSON.stringify(await kinds.page.history!(computer, id));
    expect(texts).toContain(kinds.page.saved);
    expect(texts).toContain(kinds.page.changed);
    expect(await kinds.page.save(computer, id, tab, "")).toMatchObject(kinds.page.refusal);
  }
});

it("a link turned from each end on two computers is asked once, and then the same from every end and entry", async () => {
  const [here, there] = [await entryComputer(), await entryComputer({ tracked: false })];
  const first = await here.finalize("first");
  tick();
  const second = await here.finalize("second");
  const link = (c: EntryComputer, from: string, relatedSessionId: string, relation: string) =>
    c.person("POST", `/sessions/${from}/links`, { relatedSessionId, relation });
  await link(here, first, second, "related");
  await bring(here, there, "bundle");
  await link(here, first, second, "continues");
  await link(there, second, first, "continues");
  expect(await bring(there, here, "bundle", "file")).toHaveLength(1);
  expect(await bring(here, there, "bundle")).toEqual([]);
  const ends = async (c: EntryComputer, sessionId: string) => {
    const person = (await c.person("GET", `/sessions/${sessionId}/links`)).items;
    const agent = (await c.agent("work_get_session", { sessionId })).links.items;
    return [person, agent].map((links) => links.map((one: Answered) => [one.sessionId, one.relation, one.voided]));
  };
  const same = (end: unknown[]) => [[end], [end]];
  for (const c of [here, there]) {
    expect(await ends(c, first)).toEqual(same([second, "continued_by", undefined]));
    expect(await ends(c, second)).toEqual(same([first, "continues", undefined]));
  }
  await here.agent("work_void_session", { sessionId: second, voided: true, reason: "Fictional." });
  await bring(here, there, "bundle");
  expect(await ends(there, first)).toEqual(same([second, "continued_by", true]));
  await here.person("DELETE", `/sessions/${second}`, { confirm: true });
  await bring(there, here, "bundle");
  expect(await ends(here, first)).toEqual([[], []]);
});

describe("the words of a search", () => {
  /** How many each list says it found; every record holds the word itself, and only there. */
  async function found(word: string, query: string): Promise<Record<string, number>> {
    const c = await entryComputer();
    const sessionId = await c.finalize("work", {
      summary: `Work with ${word}.`,
      ...workSummary({ nextSteps: [`Paint ${word}`], decisions: [{ text: `Keep ${word}`, origin: "user_requested" }] }),
    });
    const rule = { idempotencyKey: "rule", kind: "gotcha", title: word, body: "Dry.", sessionId };
    await c.agent("work_record_knowledge", { projectRoot: c.root, ...rule });
    buildProjections(c.store);
    const q = encodeURIComponent(query);
    const person = async (path: string) => (await c.person("GET", `${path}${c.project}&q=${q}`)).pageInfo?.total;
    const agent = (operation: string) => c.agent(operation, { projectRoot: c.root, q: query });
    return {
      sessions: await person("/sessions?"),
      items: await person("/outstanding-items?"),
      decisions: (await c.person("GET", `/session-decisions?status=all&${c.project}&q=${q}`)).total,
      knowledge: await person("/knowledge?status=active&"),
      agentItems: (await agent("work_list_outstanding_items")).total,
      agentDecisions: (await agent("work_list_decisions")).total,
      agentKnowledge: (await agent("work_search_knowledge")).total,
      search: (await c.person("GET", `/search?${c.project}&q=${q}`)).hits.length > 0 ? 1 : 0,
      agentSearch: (await agent("work_search")).hits.length > 0 ? 1 : 0,
    };
  }
  const ALL = {
    sessions: 1,
    items: 1,
    decisions: 1,
    knowledge: 1,
    agentItems: 1,
    agentDecisions: 1,
    agentKnowledge: 1,
    search: 1,
    agentSearch: 1,
  };

  it.each([
    ["Straße", "straße"],
    ["ΟΔΟΣ", "οδος"],
    ["Éclair", "ÉCLAIR"],
    ["閘門２號", "閘門２號"],
    ["閘門２號", "閘門2號"],
    ["Gate7", "ＧＡＴＥ７"],
  ])("find %s by %s everywhere", async (word, query) => {
    expect(await found(word, query)).toEqual(ALL);
  });

  // The lists read one character at a time, so that a piece of a text is always found in it; the search index composes
  // the whole text first. A half-width kana with its mark, or a letter with a mark apart, is two characters to a list.
  it.fails.each([
    ["ｶﾞｽ管", "ガス管"],
    ["Éclair", "E\u0301clair"],
  ])("KNOWN LIMITATION: find %s by %s everywhere", async (word, query) => {
    expect(await found(word, query)).toEqual(ALL);
  });
});
