// The next steps and decisions a person put in a Session's lists, when an Agent writes a list without them.
import { describe, expect, it } from "vitest";
import {
  carry,
  editSession,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";

const write = async (c: EntryComputer, sessionId: string, key: string, sections: object): Promise<Answered> => {
  tick();
  return c.agent("work_update_session_work_summary", {
    sessionId,
    idempotencyKey: key,
    mode: "patch",
    workSummary: sections,
  });
};
const codesOf = (receipt: Answered) => (receipt.notes?.items ?? []).map(({ code }: Answered) => code);
const itemsOf = async (c: EntryComputer, status: string) =>
  (await c.person("GET", `/outstanding-items?status=${status}`)).items as Answered[];
const textsOf = async (c: EntryComputer, status: string) => (await itemsOf(c, status)).map(({ text }) => text).sort();
const setStatus = (c: EntryComputer, id: string, status: string) => {
  tick();
  return c.person("PATCH", `/outstanding-items/${id}`, { status });
};

describe("a next step a person wants, that an Agent leaves off its list", () => {
  it("stays open when the person opened it again, as when they added it", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({ nextSteps: ["Agent step", "Other step"] }));
    const item = (await itemsOf(c, "pending")).find(({ text }) => text === "Agent step")!;
    await setStatus(c, item.id, "completed");
    await setStatus(c, item.id, "pending");
    const receipt = await write(c, id, "w", { nextSteps: ["Later work"] });
    expect(receipt.outstandingItems).toMatchObject({ held: 1, notNeeded: 1 });
    expect(codesOf(receipt)).toContain("held_by_user");
    expect(codesOf(receipt)).not.toContain("held_for_review");
    expect(await textsOf(c, "pending")).toEqual(["Agent step", "Later work"]);
  });

  it("is the same item, reworded, where the list has its words slightly changed", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({ nextSteps: ["Agent step"] }));
    await editSession(c, id, {
      workSummary: { nextSteps: ["Agent step", "Check the watering schedule of the orchard"] },
    });
    const item = (await itemsOf(c, "pending")).find(({ text }) => text.startsWith("Check"))!;
    const text = "Check the watering schedule of the whole orchard";
    const receipt = await write(c, id, "w", { nextSteps: ["Agent step", text] });
    expect(receipt.outstandingItems).toMatchObject({ reworded: 1 });
    expect(receipt.outstandingItems).not.toHaveProperty("held");
    expect((await itemsOf(c, "pending")).find((row) => row.id === item.id)?.text).toBe(text);
  });

  it("is told apart from one a cleanup request holds", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({ nextSteps: ["In review", "Agent step"] }));
    // A request holds every pending item of its project.
    const projectId = await c.projectId();
    const asked = await c.person("POST", "/outstanding-cleanup/requests", { projectId, idempotencyKey: "cleanup" });
    expect(asked, JSON.stringify(asked)).toHaveProperty("request");
    const receipt = await write(c, id, "w", { nextSteps: ["Agent step"] });
    expect(receipt.outstandingItems).toMatchObject({ held: 1 });
    expect(codesOf(receipt)).toEqual(["held_for_review"]);
    // Once a person closed it, it is left open no more, though the request still holds it.
    const item = (await itemsOf(c, "pending")).find(({ text }) => text === "In review")!;
    await setStatus(c, item.id, "completed");
    expect(codesOf(await write(c, id, "w", { nextSteps: ["Agent step"] }))).toEqual([]);
  });

  it("is not said to be left open while the list has it, also when the call is sent again", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({ nextSteps: ["Agent step"] }));
    await editSession(c, id, { workSummary: { nextSteps: ["Agent step", "Kept step"] } });
    for (const _sent of ["first", "again"])
      expect(codesOf(await write(c, id, "w", { nextSteps: ["Kept step", "Later step"] }))).toEqual([]);
  });

  it.each([
    ["with next steps of its own", ["Later work"]],
    ["with none left", []],
  ])("can be marked as no longer needed by the same Session, %s, and only that item", async (_name, nextSteps) => {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({ nextSteps: ["Agent step"] }));
    await editSession(c, id, { workSummary: { nextSteps: ["Agent step", "HUMAN step"] } });
    const [agents, persons] = (await itemsOf(c, "pending")).sort((a, b) => a.text.localeCompare(b.text));
    const close = (itemId: string) => {
      tick();
      return c.agent("work_resolve_outstanding_items", { sessionId: id, supersededOutstandingItemIds: [itemId] });
    };
    // Its own item it closes by leaving it off the list.
    expect(JSON.stringify(await close(agents!.id))).toContain("not_earlier");
    await write(c, id, "w", { nextSteps });
    expect(await textsOf(c, "pending")).toEqual([...nextSteps, "HUMAN step"].sort());
    expect(await close(persons!.id)).toMatchObject({ outcome: "outstanding_items_resolved" });
    expect(await textsOf(c, "pending")).toEqual(nextSteps);
    expect(await textsOf(c, "not_needed")).toContain("HUMAN step");
  });
});

describe("a decision of the person's list, that an Agent leaves off its own", () => {
  const rows = (c: EntryComputer) =>
    c.store.databaseHandle
      .prepare("SELECT id, text, retired_at IS NOT NULL AS retired FROM session_decisions ORDER BY text")
      .all() as Answered[];
  const world = async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", workSummary({ decisions: ["Agent decision"] }));
    await editSession(c, id, { workSummary: { decisions: ["Agent decision", "HUMAN decision"] } });
    return { c, id };
  };
  const human = (c: EntryComputer) => rows(c).find(({ text }) => text === "HUMAN decision");

  it("is retired with its row, and stays through every later write of the list", async () => {
    const { c, id } = await world();
    const before = human(c)!;
    await write(c, id, "one", { decisions: ["Another decision"] });
    expect(human(c)).toEqual({ ...before, retired: 1 });
    await write(c, id, "two", { decisions: ["A third decision"] });
    await write(c, id, "three", { decisions: [] });
    expect(human(c)).toEqual({ ...before, retired: 1 });
    // What the Agent alone wrote goes as before.
    expect(rows(c).map(({ text }) => text)).toEqual(["Agent decision", "HUMAN decision"]);
    await write(c, id, "back", { decisions: ["HUMAN decision"] });
    expect(human(c)).toEqual(before);
  });

  it("is retired too when the Agent completes a start record", async () => {
    const c = await entryComputer();
    const started = { verification: { status: "in_progress" } };
    const id = await c.finalize("work", { ...workSummary({ decisions: ["Agent decision"] }), ...started });
    await editSession(c, id, { workSummary: { decisions: ["HUMAN decision"] } });
    tick();
    await c.finalize("work", workSummary({ decisions: ["Another decision"] }));
    expect(human(c)?.retired).toBe(1);
  });

  it("stays retired, there and here, through an exchange of files", async () => {
    const { c, id } = await world();
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    await write(c, id, "one", { decisions: ["Another decision"] });
    await carry(c, other);
    const before = human(c)!;
    expect(human(other)).toEqual(before);
    await write(other, id, "two", { decisions: ["A third decision"] });
    await carry(other, c);
    await carry(c, other);
    for (const each of [c, other]) expect(human(each)).toEqual(before);
  });

  it("is in no list of decisions while it is retired", async () => {
    const { c, id } = await world();
    await write(c, id, "one", { decisions: ["Another decision"] });
    const listed = await c.agent("work_list_decisions", { projectRoot: c.root });
    expect(JSON.stringify(listed)).toContain("Another decision");
    expect(JSON.stringify(listed)).not.toContain("HUMAN decision");
  });
});
