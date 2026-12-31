// The text a person wrote in a Knowledge item or over a report, when an Agent's write takes its place.
import { describe, expect, it } from "vitest";
import { carry, entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const THEIRS = "Gates are shut at dusk.";
const record = async (c: EntryComputer) =>
  (
    await c.agent("work_record_knowledge", {
      projectRoot: c.root,
      idempotencyKey: "gates",
      kind: "gotcha",
      title: "Gates",
      body: "Gates are shut.",
    })
  ).knowledge.id as string;
const update = (c: EntryComputer, knowledgeId: string, fields: object) => {
  tick();
  return c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId, ...fields });
};
const personEdits = async (c: EntryComputer, id: string, fields: object) => {
  tick();
  const answer = await c.person("PATCH", `/knowledge/${id}`, { projectRoot: c.root, ...fields });
  expect(answer.outcome, JSON.stringify(answer)).toBe("knowledge_updated");
};
const fieldsOf = ({ replaced }: Answered): string[] =>
  replaced === undefined ? [] : replaced.items.map(({ field }: Answered) => field);
const bodiesIn = async (c: EntryComputer, id: string) =>
  (await c.knowledgeHistory(id)).map(({ before }) => before?.body as string | undefined);

describe("the text of a Knowledge item", () => {
  it("is told when an Agent replaces what the person wrote, and is in the history once", async () => {
    const c = await entryComputer();
    const id = await record(c);
    await personEdits(c, id, { body: THEIRS });
    const receipt = await update(c, id, { body: "Gates are open.", title: "Gate" });
    expect(fieldsOf(receipt)).toEqual(["body"]);
    expect(receipt.notes.items).toEqual([
      { code: "text_replaced", say: expect.stringContaining("work_get_knowledge_history") },
    ]);
    expect((await bodiesIn(c, id)).filter((body) => body === THEIRS)).toHaveLength(1);
  });

  it("is not told where it was the Agent's, stays as it is, or held nothing", async () => {
    const c = await entryComputer();
    const id = await record(c);
    expect(await update(c, id, { body: "Gates are open.", tags: ["gate"] })).not.toHaveProperty("replaced");
    await personEdits(c, id, { body: "Gates stick." });
    await personEdits(c, id, { body: THEIRS });
    const same = await update(c, id, { body: THEIRS, title: "Gate" });
    expect(same).not.toHaveProperty("replaced");
    expect(same).not.toHaveProperty("notes");
  });

  it("is judged by the last change of the field, though both changes are of one millisecond", async () => {
    const c = await entryComputer();
    const id = await record(c);
    await c.person("PATCH", `/knowledge/${id}`, { projectRoot: c.root, body: THEIRS });
    // A later change of another field is not one of this.
    await c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId: id, title: "Gate" });
    expect(fieldsOf(await update(c, id, { body: "Gates are open." }))).toEqual(["body"]);
    expect(fieldsOf(await update(c, id, { body: "Gates are gone." }))).toEqual([]);
  });

  it("is told where the history does not say who wrote it, or says another text", async () => {
    const c = await entryComputer();
    const id = await record(c);
    const db = c.store.databaseHandle;
    db.prepare("UPDATE knowledge SET body = ? WHERE id = ?").run("Of nobody here.", id);
    expect(fieldsOf(await update(c, id, { body: "Gates are open." }))).toEqual(["body"]);
    db.exec("UPDATE knowledge_audit SET after_json = json_remove(after_json, '$.writer')");
    expect(fieldsOf(await update(c, id, { body: "Gates are gone." }))).toEqual(["body"]);
    db.exec("DELETE FROM knowledge_audit");
    expect(fieldsOf(await update(c, id, { body: "Gates are shut again." }))).toEqual(["body"]);
  });

  it("is told where the row that made the item is gone, though an Agent wrote every other", async () => {
    const c = await entryComputer();
    const id = await record(c);
    expect(fieldsOf(await update(c, id, { body: "Gates are open." }))).toEqual([]);
    c.store.databaseHandle.exec("DELETE FROM knowledge_audit WHERE before_json IS NULL");
    expect(fieldsOf(await update(c, id, { body: "Gates are gone." }))).toEqual(["body"]);
  });

  it("is told where the user wrote it once, though an Agent wrote the same again", async () => {
    const c = await entryComputer();
    const id = await record(c);
    await personEdits(c, id, { tags: ["dusk"] });
    expect(fieldsOf(await update(c, id, { tags: ["dawn"] }))).toEqual(["tags"]);
    expect(fieldsOf(await update(c, id, { tags: ["dusk"] }))).toEqual([]);
    expect(fieldsOf(await update(c, id, { tags: ["noon"] }))).toEqual(["tags"]);
  });

  it("is told each time the call is sent again: one that changes nothing is not the last write", async () => {
    const c = await entryComputer();
    const id = await record(c);
    await personEdits(c, id, { body: THEIRS });
    for (const _sent of ["first", "again", "and again"])
      expect(fieldsOf(await update(c, id, { body: "Gates are open." }))).toEqual(["body"]);
  });

  it("comes with its history and its writers to another computer", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = await record(one);
    await personEdits(one, id, { body: THEIRS });
    await carry(one, two);
    expect(fieldsOf(await update(two, id, { title: "Gate" }))).toEqual([]);
    expect(fieldsOf(await update(two, id, { body: "Gates are open." }))).toEqual(["body"]);
    expect(await bodiesIn(two, id)).toContain(THEIRS);
  });
});

describe("the sections of a page a person wrote", () => {
  const PAGE = { heading: "Gates", content: THEIRS };
  const cites = (source: string, ...sections: object[]) =>
    sections.map((section) => ({ ...section, sourceSessionIds: [source] }));
  let keys = 0;
  const save = async (c: EntryComputer, sections: object[], more: object = {}) => {
    tick();
    const sent = { projectRoot: c.root, slug: "gates", idempotencyKey: `save ${(keys += 1)}`, sections, ...more };
    const receipt = await c.agent("work_save_knowledge_page", sent);
    expect(receipt.outcome).toBe("knowledge_page_saved");
    return { sent, receipt };
  };
  const codes = ({ notes }: Answered): string[] => (notes?.items ?? []).map(({ code }: Answered) => code);
  /** The person writes these sections into the page. */
  const personSaves = async (c: EntryComputer, sections: object[]): Promise<string> => {
    const { items } = await c.person("GET", `/knowledge-pages?${c.project}`);
    const { id, version } = items.find(({ slug }: { slug: string }) => slug === "gates");
    tick();
    const answer = await c.person("PATCH", `/knowledge-pages/${id}`, { sections, baseVersion: version });
    expect(answer.outcome, JSON.stringify(answer)).toBe("knowledge_page_updated");
    return id;
  };
  const requested = async () => {
    const c = await entryComputer();
    const source = await c.finalize("work");
    const page = { projectRoot: c.root, slug: "gates", title: "Gates", question: "Which are shut?" };
    await c.agent("work_request_knowledge_page_update", page);
    return { c, source, agents: { heading: "Fences", content: "Fences stand." } };
  };
  /** An Agent's page of two sections, the second of which the person then wrote over. */
  const edited = async () => {
    const { c, source, agents } = await requested();
    await save(c, cites(source, agents, { heading: "Gates", content: "Gates are shut." }));
    return { c, id: await personSaves(c, cites(source, agents, PAGE)), source, agents };
  };

  it("are told when an Agent saves over them without a read, also when it is sent again", async () => {
    const { c, id, source, agents } = await edited();
    const { sent, receipt } = await save(c, cites(source, agents));
    expect(codes(receipt)).toEqual(["earlier_version_text"]);
    expect(codes(await c.agent("work_save_knowledge_page", sent))).toEqual(["earlier_version_text"]);
    const kept = c.store.databaseHandle
      .prepare("SELECT author FROM knowledge_page_versions WHERE page_id = ? AND sections_json LIKE ?")
      .all(id, `%${THEIRS}%`);
    expect(kept).toEqual([{ author: "web" }]);
  });

  it("are told where the first version of the page is the person's", async () => {
    const { c, source, agents } = await requested();
    await personSaves(c, cites(source, PAGE));
    expect(codes((await save(c, cites(source, agents))).receipt)).toEqual(["earlier_version_text"]);
  });

  it("are not told where they stay, or where only an Agent's section goes", async () => {
    const { c, source, agents } = await edited();
    expect(codes((await save(c, cites(source, agents, PAGE))).receipt)).toEqual([]);
    expect(codes((await save(c, cites(source, PAGE))).receipt)).toEqual([]);
    // Saved again by the Agent as it was, the section is still the person's.
    expect(codes((await save(c, cites(source, agents))).receipt)).toEqual(["earlier_version_text"]);
    expect(codes((await save(c, cites(source, { heading: "Walls", content: "None." }))).receipt)).toEqual([]);
  });

  it("are not told to an Agent that read them", async () => {
    const { c, source, agents } = await edited();
    const { reviewToken } = await c.agent("work_get_knowledge_page_context", { projectRoot: c.root, slug: "gates" });
    expect(codes((await save(c, cites(source, agents), { reviewToken })).receipt)).toEqual([]);
  });
});

describe("the words of the person over a report", () => {
  const publish = async (c: EntryComputer, source: string, more: object = {}) => {
    tick();
    const { request } = await c.agent("work_request_report_synthesis", {
      period: "day",
      projectId: await c.projectId(),
      idempotencyKey: `ask ${Date.now()}`,
    });
    const report = {
      requestId: request.id,
      title: "The day",
      executiveSummary: "One work.",
      highlights: [{ title: "Outcome", detail: "Done.", sourceSessionIds: [source] }],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [source],
      generatedByAgent: "test",
      promptVersion: "4",
      ...more,
    };
    return { report, receipt: await c.agent("work_save_report_summary", report) };
  };
  const overrides = [{ section: "highlights", ordinal: 0, title: "Theirs", detail: THEIRS }];
  const presentation = (summaryId: string) => `/reports/summaries/${summaryId}/presentation`;
  const present = async (c: EntryComputer, summaryId: string, expectedRevision: number, state: object) =>
    expect(
      await c.person("PATCH", presentation(summaryId), {
        expectedRevision,
        state: { pinned: [], hidden: [], overrides: [], ...state },
      }),
    ).toMatchObject({ outcome: "report_presentation" });
  const codes = ({ notes }: Answered): string[] => (notes?.items ?? []).map(({ code }: Answered) => code);

  it("stay with their version, and the receipt of the next one says so, also when it is sent again", async () => {
    const c = await entryComputer();
    const source = await c.finalize("work");
    const first = await publish(c, source);
    expect(codes(first.receipt)).toEqual([]);
    await present(c, first.receipt.summary.id, 0, { overrides });
    const second = await publish(c, source);
    expect(codes(second.receipt)).toEqual(["earlier_version_text"]);
    expect((await c.person("GET", presentation(first.receipt.summary.id))).state.overrides).toEqual(overrides);
    const again = await c.agent("work_save_report_summary", second.report);
    expect(again.duplicate).toBe(true);
    expect(codes(again)).toEqual(["earlier_version_text"]);
    // The version after that takes the place of one the person wrote nothing in.
    expect(codes((await publish(c, source)).receipt)).toEqual([]);
  });

  it("are not told where the person only pinned a section or took the words back", async () => {
    const c = await entryComputer();
    const source = await c.finalize("work");
    const pinned = (await publish(c, source)).receipt.summary.id;
    await present(c, pinned, 0, { pinned: ["highlights"] });
    const next = await publish(c, source);
    expect(codes(next.receipt)).toEqual([]);
    await present(c, next.receipt.summary.id, 0, { overrides });
    await present(c, next.receipt.summary.id, 1, {});
    expect(codes((await publish(c, source)).receipt)).toEqual([]);
  });
});
