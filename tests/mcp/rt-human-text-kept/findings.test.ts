// Red team of #747: what the review found, as an Agent and a person reach it.
import { describe, expect, it } from "vitest";
import { importChoosing } from "../../helpers/import-choices.js";
import {
  carry,
  editSession,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../../helpers/entry-computer.js";

const codesOf = ({ notes }: Answered): string[] => (notes?.items ?? []).map(({ code }: Answered) => code);
const fieldsOf = ({ replaced }: Answered): string[] => (replaced?.items ?? []).map(({ field }: Answered) => field);
const toldBy = (answer: Answered) => ({ fields: fieldsOf(answer), codes: codesOf(answer) });
const TOLD = (field: string) => ({ fields: [field], codes: ["text_replaced"] });

/** The same call twice, as after an answer that was lost on its way. */
async function twice(c: EntryComputer, operation: string, input: object) {
  tick();
  const first = await c.agent(operation, input);
  tick();
  return [toldBy(first), toldBy(await c.agent(operation, input))];
}
let keys = 0;
const patch = async (c: EntryComputer, sessionId: string, sections: object) => {
  tick();
  const sent = { sessionId, idempotencyKey: `patch ${(keys += 1)}`, mode: "patch", workSummary: sections };
  return c.agent("work_update_session_work_summary", sent);
};
const summarize = async (c: EntryComputer, sessionId: string, summary: string) => {
  tick();
  return c.agent("work_update_session_summary", { sessionId, idempotencyKey: `summary ${(keys += 1)}`, summary });
};
const itemOf = (c: EntryComputer, text: string) =>
  String(c.store.databaseHandle.prepare("SELECT id FROM outstanding_items WHERE text = ?").get(text)!.id);

describe("M1: a write sent again is answered with what the first answer told", () => {
  it("that the person's step stays open, though the call has its key", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({ nextSteps: ["Paint the gate"] }));
    await editSession(c, id, { workSummary: { nextSteps: ["Paint the gate", "Oil the hinge"] } });
    const sent = {
      sessionId: id,
      idempotencyKey: "u",
      mode: "patch",
      workSummary: { nextSteps: ["Paint the gate"] },
    };
    const [first, again] = await twice(c, "work_update_session_work_summary", sent);
    expect(first!.codes).toContain("held_by_user");
    expect(again).toEqual(first);
  });

  it("that the title was the person's", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work");
    await editSession(c, id, { title: "Theirs" });
    const [first, again] = await twice(c, "work_update_session_title", { sessionId: id, title: "Agent's" });
    expect(first).toEqual(TOLD("title"));
    expect(again).toEqual(first);
  });

  it("that the verification was the person's", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work");
    await editSession(c, id, { verification: { status: "failed", summary: "Theirs" } });
    const sent = { sessionId: id, verification: { status: "passed", summary: "Agent's" } };
    const [first, again] = await twice(c, "work_update_session_metadata", sent);
    expect(first).toEqual(TOLD("verification"));
    expect(again).toEqual(first);
  });

  it("that the Knowledge was the person's", async () => {
    const c = await entryComputer();
    const made = { projectRoot: c.root, idempotencyKey: "k", kind: "gotcha", title: "Gate", body: "Agent's" };
    const { knowledge } = await c.agent("work_record_knowledge", made);
    await c.person("PATCH", `/knowledge/${knowledge.id}`, { projectRoot: c.root, body: "Theirs" });
    const sent = { projectRoot: c.root, knowledgeId: knowledge.id, body: "Agent's again" };
    const [first, again] = await twice(c, "work_update_knowledge", sent);
    expect(first).toEqual(TOLD("body"));
    expect(again).toEqual(first);
  });

  it("that the items a voided Session closed stay closed", async () => {
    const c = await entryComputer();
    await c.finalize("work", workSummary({ nextSteps: ["Paint the gate"] }));
    tick();
    const closer = await c.finalize("closer", { resolvedOutstandingItemIds: [itemOf(c, "Paint the gate")] });
    const [first, again] = await twice(c, "work_void_session", {
      sessionId: closer,
      voided: true,
      reason: "A mistake.",
    });
    expect(first!.codes).toEqual(["closed_items_stay"]);
    expect(again).toEqual(first);
  });
});

describe("M2: words of the Agent the person put back", () => {
  it("are the person's choice, kept and told when an Agent replaces them", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", { summary: "The gate stays shut." });
    await editSession(c, id, { summary: "The gate is open." });
    await editSession(c, id, { summary: "The gate stays shut." });
    const answer = await summarize(c, id, "The gate is gone.");
    expect(fieldsOf(answer)).toEqual(["summary"]);
    expect(JSON.stringify(await c.person("GET", `/sessions/${id}`))).toContain("The gate stays shut.");
  });

  it("are told of a Knowledge item, whose history has who wrote last", async () => {
    const c = await entryComputer();
    const made = { projectRoot: c.root, idempotencyKey: "k", kind: "gotcha", title: "Gate", body: "Shut." };
    const { knowledge } = await c.agent("work_record_knowledge", made);
    for (const body of ["Open.", "Shut."]) {
      tick();
      await c.person("PATCH", `/knowledge/${knowledge.id}`, { projectRoot: c.root, body });
    }
    const sent = { projectRoot: c.root, knowledgeId: knowledge.id, body: "Gone." };
    expect(toldBy(await c.agent("work_update_knowledge", sent))).toEqual(TOLD("body"));
  });
});

describe("M3: the note of a step that stays open", () => {
  it("tells the way for each kind: one the person added can go, one they opened again is theirs to close", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({ nextSteps: ["Paint the gate", "Oil the hinge"] }));
    await patch(c, id, { nextSteps: ["Oil the hinge"] });
    const reopened = itemOf(c, "Paint the gate");
    tick();
    await c.person("PATCH", `/outstanding-items/${reopened}`, { status: "pending" });
    await editSession(c, id, { workSummary: { nextSteps: ["Oil the hinge", "Theirs"] } });
    const { notes } = await patch(c, id, { nextSteps: ["Oil the hinge"] });
    const { say } = notes.items.find(({ code }: Answered) => code === "held_by_user");
    expect(say).toContain("One the user added that is no longer needed: work_resolve_outstanding_items");
    expect(say).toContain("One this Session closed and the user opened again: leave it to the user");
    tick();
    const close = (item: string) =>
      c.agent("work_resolve_outstanding_items", { sessionId: id, supersededOutstandingItemIds: [item] });
    expect(await close(itemOf(c, "Theirs"))).toMatchObject({ superseded: 1 });
    expect(await close(reopened)).toMatchObject({ superseded: 0 });
  });
});

describe("M4: a person's item in a list of a Knowledge item", () => {
  it.each(["tags", "references", "appliesTo"])(
    "is told when it goes, though an Agent sent it back once: %s",
    async (field) => {
      const c = await entryComputer();
      const made = { projectRoot: c.root, idempotencyKey: "k", kind: "gotcha", title: "Gate", body: "Shut." };
      const { knowledge } = await c.agent("work_record_knowledge", { ...made, [field]: ["src/agent.ts"] });
      const update = (list: string[]) =>
        c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId: knowledge.id, [field]: list });
      tick();
      const sent = { projectRoot: c.root, [field]: ["src/agent.ts", "src/theirs.ts"] };
      await c.person("PATCH", `/knowledge/${knowledge.id}`, sent);
      tick();
      const added = await update(["src/agent.ts", "src/theirs.ts", "src/more.ts"]);
      expect(added.outcome).toBe("knowledge_updated");
      tick();
      expect(fieldsOf(await update(["src/agent.ts"]))).toEqual([field]);
    },
  );
});

describe("L1: a list whose first item stays", () => {
  it("is told and kept once, not at every later write of the Agent", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({ outcomes: ["The gate holds."] }));
    await editSession(c, id, { workSummary: { outcomes: ["The gate holds.", "Theirs"] } });
    const told: string[][] = [];
    for (const text of ["One", "Two", "Three"])
      told.push(fieldsOf(await patch(c, id, { outcomes: ["The gate holds.", text] })));
    expect(told).toEqual([["workSummary.outcomes"], [], []]);
  });
});

describe("held", () => {
  it("a file made by hand gives no text a mark", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = await one.finalize("work");
    await editSession(one, id, { summary: "Theirs" });
    const bundle = await one.file();
    const cell = one.store.databaseHandle.prepare("SELECT request_fingerprint AS cell FROM sessions").get()!.cell;
    for (const row of bundle.tables.sessions) row.request_fingerprint = cell;
    const remap = [{ from: one.root, to: two.root }];
    const refused = await two.person("POST", "/import", { bundle, remap, strategy: "newer-wins" });
    if (refused.outcome !== "project_data_imported") await carry(one, two);
    await two.person("PATCH", `/projects/${await two.projectId()}`, { status: "tracked" });
    expect(two.store.databaseHandle.prepare("SELECT request_fingerprint AS cell FROM sessions").get()!.cell).toBeNull();
    expect(fieldsOf(await summarize(two, id, "Agent's"))).toEqual(["summary"]);
  });

  it.each(["file", "local", "undecided"] as const)(
    "the words of both persons are on the computer that took a side: %s",
    async (side) => {
      const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
      const id = await one.finalize("work");
      await carry(one, two);
      const check = (summary: string) => ({ status: "failed", summary });
      await editSession(two, id, { title: "Theirs", summary: "Their summary", verification: check("Their check") });
      await editSession(one, id, { title: "Other title", verification: check("Other check") });
      tick();
      const bundle = await one.file();
      const input = { bundle, remap: [{ from: one.root, to: two.root }], strategy: "newer-wins" };
      importChoosing(two.store, input as Parameters<typeof importChoosing>[1], side);
      const read = JSON.stringify(await two.person("GET", `/sessions/${id}`));
      expect(["Theirs", "Their summary", "Their check"].filter((words) => !read.includes(words))).toEqual([]);
    },
  );
});
