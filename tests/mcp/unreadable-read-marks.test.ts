// One record read names the stored value nobody can read, instead of showing it as empty.
import { describe, expect, it } from "vitest";
import { entryComputer, workSummary, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const damage = (c: EntryComputer, table: string, column: string, text: string) =>
  c.store.databaseHandle.prepare(`UPDATE ${table} SET ${column} = ?`).run(text);

describe("one record of work", () => {
  const VIEWS = [{}, { view: "handoff" }, { select: ["session.summary"] }];
  async function work(text?: string) {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({ nextSteps: ["Paint"] }));
    if (text !== undefined) damage(c, "sessions", "work_summary_json", text);
    const agent = async (more: object) => (await c.agent("work_get_session", { sessionId: id, ...more })).session;
    return { agent, person: async () => (await c.person("GET", `/sessions/${id}`)).session as Answered };
  }

  it.each(["{", "7", "null", '{"nextSteps":7}'])("names a summary nobody can read: %s", async (text) => {
    const { agent, person } = await work(text);
    expect((await person()).unreadable).toEqual(["workSummary"]);
    for (const view of VIEWS) expect((await agent(view)).unreadable, JSON.stringify(view)).toEqual(["workSummary"]);
  });

  it.each([undefined, "{}", '{"nextSteps":null}'])("names nothing beside a summary that reads: %s", async (text) => {
    const { agent, person } = await work(text);
    expect(await person()).not.toHaveProperty("unreadable");
    for (const view of VIEWS) expect(await agent(view), JSON.stringify(view)).not.toHaveProperty("unreadable");
  });
});

describe("a Knowledge page", () => {
  async function page(text?: string) {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({}));
    const at = { projectRoot: c.root, slug: "gates" };
    await c.agent("work_request_knowledge_page_update", { ...at, title: "Gates", question: "Which are shut?" });
    const sections = [{ heading: "North", content: "Shut at dusk.", sourceSessionIds: [id] }];
    await c.agent("work_save_knowledge_page", { ...at, idempotencyKey: "page", sections });
    if (text !== undefined) damage(c, "knowledge_pages", "sections_json", text);
    return {
      agent: (await c.agent("work_get_knowledge_page_context", at)).page as Answered,
      person: ((await c.person("GET", "/knowledge-pages")).items as Answered[])[0]!,
    };
  }

  it.each(["{", "7", '[{"heading":7}]'])("names sections nobody can read: %s", async (text) => {
    const { agent, person } = await page(text);
    expect(person.unreadable).toEqual(["sections"]);
    expect(agent.unreadable).toEqual(["sections"]);
  });

  it("names nothing beside sections that read", async () => {
    const { agent, person } = await page();
    expect(person.sections).toHaveLength(1);
    expect(person).not.toHaveProperty("unreadable");
    expect(agent).not.toHaveProperty("unreadable");
  });
});
