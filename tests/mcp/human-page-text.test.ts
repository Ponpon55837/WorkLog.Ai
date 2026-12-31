// The title and the question a person gave a Knowledge page, when an Agent asks for an update of the page.
import { describe, expect, it } from "vitest";
import { entryComputer, type EntryComputer } from "../helpers/entry-computer.js";

const SLUG = "gates";
const THEIRS = { title: "Garden gates", question: "Which gates are shut at night?" };
const OTHER = { title: "Gate overview", question: "What is a gate?" };

const ask = (c: EntryComputer, text: object = {}) =>
  c.agent("work_request_knowledge_page_update", { projectRoot: c.root, slug: SLUG, ...text });
const personAsks = (c: EntryComputer, text: object = {}) =>
  c.person("POST", "/knowledge-pages/update-requests", { projectRoot: c.root, slug: SLUG, ...text });
const pageOf = async (c: EntryComputer) => {
  const { items } = await c.person("GET", `/knowledge-pages?${c.project}`);
  const { title, question, updateRequestsWaiting } = items.find(({ slug }: { slug: string }) => slug === SLUG);
  return { title, question, updateRequestsWaiting };
};

describe("the title and the question of a page that is here", () => {
  it("stay when an Agent sends others, and the receipt says so", async () => {
    const c = await entryComputer();
    await personAsks(c, THEIRS);
    const receipt = await ask(c, OTHER);
    expect(receipt).toMatchObject({
      outcome: "knowledge_page_update_requested",
      notChanged: ["title", "question"],
      notes: { items: [{ code: "page_text_stays", say: expect.stringContaining("Ask the user to change it") }] },
    });
    expect(await pageOf(c)).toEqual({ ...THEIRS, updateRequestsWaiting: 2 });
  });

  it("are named only where the Agent's differs", async () => {
    const c = await entryComputer();
    await personAsks(c, THEIRS);
    expect((await ask(c, { ...THEIRS, question: OTHER.question })).notChanged).toEqual(["question"]);
    for (const text of [THEIRS, {}]) {
      const receipt = await ask(c, text);
      expect(receipt).not.toHaveProperty("notChanged");
      expect(receipt).not.toHaveProperty("notes");
    }
  });

  it("are the Agent's on a page it creates, and then a person's to change", async () => {
    const c = await entryComputer();
    const created = await ask(c, OTHER);
    expect(created).not.toHaveProperty("notChanged");
    expect(await pageOf(c)).toMatchObject(OTHER);
    await personAsks(c, THEIRS);
    expect(await pageOf(c)).toMatchObject(THEIRS);
  });

  it("are what the person's editor, opened before the Agent asked, still shows and sends", async () => {
    const c = await entryComputer();
    await personAsks(c, THEIRS);
    const shown = await pageOf(c);
    await ask(c, OTHER);
    const sent = { title: shown.title, question: "Which gates are shut in winter?" };
    const answer = await personAsks(c, sent);
    expect(answer).not.toHaveProperty("notChanged");
    expect(await pageOf(c)).toMatchObject(sent);
  });
});
