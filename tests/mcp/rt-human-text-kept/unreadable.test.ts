// Round two of the red team of #747: what is said where a stored cell that would tell whose a text was cannot be read.
import { describe, expect, it } from "vitest";
import { entryComputer, tick, type Answered } from "../../helpers/entry-computer.js";

const notesOf = ({ notes }: Answered): string => JSON.stringify(notes?.items ?? []);

/** A Knowledge page that only an Agent wrote, in two versions, the last of which `damage` writes over. */
async function agentsPage(damage?: string) {
  const c = await entryComputer();
  const source = await c.finalize("work");
  const page = { projectRoot: c.root, slug: "gates" };
  await c.agent("work_request_knowledge_page_update", { ...page, title: "Gates", question: "Which are shut?" });
  const save = (content: string) => {
    tick();
    const sections = [{ heading: "Gates", content, sourceSessionIds: [source] }];
    return c.agent("work_save_knowledge_page", { ...page, idempotencyKey: content, sections });
  };
  await save("Gates are shut.");
  await save("Gates stick.");
  if (damage) {
    const change = c.store.databaseHandle.prepare(
      "UPDATE knowledge_page_versions SET sections_json = ? WHERE version = 2",
    );
    expect(Number(change.run(damage).changes)).toBe(1);
  }
  return { save };
}

describe("a page that only an Agent wrote", () => {
  it("is not told to hold the user's words", async () => {
    const { save } = await agentsPage();
    expect(notesOf(await save("Gates are open."))).toBe("[]");
  });
  // Nothing says that a version that cannot be read holds words of the user.
  it("is told at most as one that may hold the user's words, where a version cannot be read", async () => {
    const { save } = await agentsPage("{bad");
    expect(notesOf(await save("Gates are open."))).not.toContain("holds text the user wrote in it");
  });
  it("is not told so for good: a version that cannot be read is passed after two saves", async () => {
    const { save } = await agentsPage("{bad");
    await save("Gates are open.");
    await save("Gates are new.");
    expect(notesOf(await save("Gates are old."))).toBe("[]");
  });
});

describe("a Knowledge item that only an Agent wrote, with a damaged row in its history", () => {
  async function agentsItem() {
    const c = await entryComputer();
    const made = { projectRoot: c.root, idempotencyKey: "k", kind: "gotcha", title: "Gate", body: "First." };
    const { knowledge } = await c.agent("work_record_knowledge", made);
    const update = async (fields: object): Promise<string[]> => {
      tick();
      const answer = await c.agent("work_update_knowledge", {
        projectRoot: c.root,
        knowledgeId: knowledge.id,
        ...fields,
      });
      expect(answer.outcome).toBe("knowledge_updated");
      return (answer.replaced?.items ?? []).map(({ field }: Answered) => field);
    };
    const damageAll = () => c.store.databaseHandle.prepare("UPDATE knowledge_audit SET after_json = '{bad'").run();
    return { update, damageAll };
  }
  // The row that cannot be read may be of the user, and of any text: nothing is proven the Agent's while it is there.
  it("tells every field an Agent replaces, for as long as the row is there", async () => {
    const { update, damageAll } = await agentsItem();
    await update({ body: "Second." });
    damageAll();
    expect(await update({ body: "Third." })).toEqual(["body"]);
    expect(await update({ body: "Fourth." })).toEqual(["body"]);
    expect(await update({ title: "Hinge" })).toEqual(["title"]);
    expect(await update({ title: "Yard", body: "Fifth." })).toEqual(["title", "body"]);
  });
  it("does not take an older damaged row for the last write, which replaced only the body", async () => {
    const { update, damageAll } = await agentsItem();
    damageAll();
    await update({ body: "Second." });
    await update({ body: "Third." });
    expect(await update({ body: "Third.", title: "Gate" })).toEqual(["body"]);
  });
});
