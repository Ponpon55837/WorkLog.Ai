// A record that is read names the stored value nobody can read, instead of showing it as empty.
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

  it("is named so by every list that holds the record, beside one that reads", async () => {
    const c = await entryComputer();
    const ids = [await c.finalize("bad", workSummary({})), await c.finalize("good", workSummary({}))];
    c.store.databaseHandle.prepare("UPDATE sessions SET work_summary_json = '{' WHERE id = ?").run(ids[0]!);
    const day = (await c.person("GET", `/sessions/${ids[0]}`)).session as Answered;
    const range = `period=month&date=${String(day.completedAt).slice(0, 10)}&timeZone=UTC`;
    for (const path of ["/sessions", "/sessions?limit=50", `/reports?${range}`]) {
      const answer = await c.person("GET", path);
      const listed = (answer.items ?? answer.sessions) as Answered[];
      const marks = Object.fromEntries(listed.map((session) => [session.id, session.unreadable]));
      expect(marks, path).toEqual({ [ids[0]!]: ["workSummary"], [ids[1]!]: undefined });
    }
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

  it("asks for a look at sections nobody can read", async () => {
    const { person } = await page("{");
    expect(person.needsReview).toBe(true);
    expect((await page("[]")).person).not.toHaveProperty("needsReview");
  });

  it("is another reminder than that of a page without sections, so that no answer to one hides the other", async () => {
    const c = await entryComputer();
    const page = { slug: "gates", title: "Gates", question: "Which are shut?" };
    await c.agent("work_request_knowledge_page_update", { projectRoot: c.root, ...page });
    const revision = async (text: string) => {
      damage(c, "knowledge_pages", "sections_json", text);
      const items = (await c.person("GET", "/attention")).items as Answered[];
      const all = items.flatMap((item) => [item, ...((item.preview ?? []) as Answered[])]);
      return all.find((item) => item.kind === "knowledge_page" && item.sourceRevision)?.sourceRevision;
    };
    const [empty, again, bad] = [await revision("[]"), await revision("[ ]"), await revision("{")];
    expect(bad).toMatch(/^[0-9a-f]{64}$/u);
    expect(again).toBe(empty);
    expect(bad).not.toBe(empty);
  });

  it("names nothing beside sections that read", async () => {
    const { agent, person } = await page();
    expect(person.sections).toHaveLength(1);
    expect(person).not.toHaveProperty("unreadable");
    expect(agent).not.toHaveProperty("unreadable");
  });
});
