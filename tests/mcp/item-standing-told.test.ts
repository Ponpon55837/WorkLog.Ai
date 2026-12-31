// What an Agent is told of an item is the state the item has: closed, held back, or opened again by the user.
import { describe, expect, it } from "vitest";
import { entryComputer, tick, workSummary, type Answered, type Page } from "../helpers/entry-computer.js";

const FIRST = "Water the fictional orchard";
const SECOND = "Paint the fictional fence";
const LISTED = workSummary({ nextSteps: [FIRST, SECOND] });
const started = { verification: { status: "in_progress" } };

async function world() {
  const c = await entryComputer();
  const items = async (): Promise<Answered[]> => {
    const pages = await Promise.all(
      ["pending", "completed", "not_needed"].map((status) => c.person("GET", `/outstanding-items?status=${status}`)),
    );
    return pages.flatMap((page) => (page as unknown as Page).items);
  };
  const itemOf = async (text: string) => (await items()).find((item) => item.text === text)!;
  const set = async (text: string, status: string) =>
    c.person("PATCH", `/outstanding-items/${(await itemOf(text)).id}`, { status });
  const resolve = async (sessionId: string, text: string, list = "resolvedOutstandingItemIds") =>
    c.agent("work_resolve_outstanding_items", { sessionId, [list]: [(await itemOf(text)).id] });
  const save = async (key: string, more: object = {}): Promise<Answered> => {
    tick();
    return c.agent("work_finalize_session", {
      projectRoot: c.root,
      idempotencyKey: key,
      title: `Work ${key}`,
      summary: `Synthetic work ${key}.`,
      changedFiles: [],
      verification: { status: "passed" },
      ...workSummary({}),
      ...more,
    });
  };
  const patch = async (sessionId: string, nextSteps: string[], idempotencyKey: string) =>
    c.agent("work_update_session_work_summary", {
      sessionId,
      idempotencyKey,
      mode: "patch",
      workSummary: { nextSteps },
    });
  return { c, itemOf, set, resolve, save, patch };
}

describe("an item the user opened again", () => {
  it.each(["resolvedOutstandingItemIds", "supersededOutstandingItemIds"])(
    "is not closed again nor said to be closed by the Session that closed it: %s",
    async (list) => {
      const { itemOf, set, resolve, save } = await world();
      await save("source", LISTED);
      const { session } = await save("closer", workSummary({ nextSteps: ["Mow the fictional lawn"] }));
      const status = list === "resolvedOutstandingItemIds" ? "completed" : "not_needed";
      await resolve(session.id, FIRST, list);
      expect((await itemOf(FIRST)).status).toBe(status);
      expect(await resolve(session.id, FIRST, list)).toMatchObject({ alreadyApplied: 1, duplicate: true });

      tick();
      await set(FIRST, "pending");
      expect(await resolve(session.id, FIRST, list)).toMatchObject({
        duplicate: false,
        alreadyApplied: 0,
        unchanged: { [list]: { reopened: [0] } },
      });
      expect((await itemOf(FIRST)).status).toBe("pending");

      const later = await save("later", workSummary({ nextSteps: ["Mow the fictional lawn"] }));
      expect(await resolve(later.session.id, FIRST, list)).not.toHaveProperty("unchanged");
      expect((await itemOf(FIRST)).status).toBe(status);
      // Closed by another Session since: the status it has is not this one's doing.
      expect(await resolve(session.id, FIRST, list)).toMatchObject({
        alreadyApplied: 0,
        unchanged: { [list]: { [`already_${status}`]: [0] } },
      });
    },
  );

  it("is not closed again by the completion of the start record that closed it", async () => {
    const { itemOf, set, save } = await world();
    await save("source", LISTED);
    const id = (await itemOf(FIRST)).id;
    await save("work", { ...started, resolvedOutstandingItemIds: [id] });
    tick();
    await set(FIRST, "pending");
    const done = await save("work", { resolvedOutstandingItemIds: [id] });
    expect(done.unresolved.items).toEqual([{ id, list: "resolvedOutstandingItemIds", code: "reopened" }]);
    expect((await itemOf(FIRST)).status).toBe("pending");
  });

  it("can be closed by the Session that took it off its list and put it back", async () => {
    const { itemOf, resolve, save, patch } = await world();
    const { session } = await save("source", LISTED);
    await patch(session.id, [SECOND], "off");
    await patch(session.id, [FIRST, SECOND], "on");
    expect(await resolve(session.id, FIRST)).toMatchObject({ resolved: 1 });
    expect((await itemOf(FIRST)).status).toBe("completed");
  });

  it("is not counted as closed by the completion of the start record that dropped it", async () => {
    const { set, save } = await world();
    await save("work", { ...started, ...LISTED });
    await save("work", { ...started, ...workSummary({ nextSteps: [SECOND] }) });
    await set(FIRST, "pending");
    const done = await save("work", workSummary({ nextSteps: [SECOND] }));
    expect(done.counts?.notNeeded).toBeUndefined();
  });
});

describe("an item closed before the Agent names it", () => {
  it.each([
    ["completed", "already_completed"],
    ["not_needed", "already_not_needed"],
  ])("is told by the state it has: %s", async (status, code) => {
    const { itemOf, set, resolve, save } = await world();
    await save("source", LISTED);
    await set(FIRST, status);
    const id = (await itemOf(FIRST)).id;
    const done = await save("later", { resolvedOutstandingItemIds: [id] });
    expect(done.unresolved.items).toEqual([{ id, list: "resolvedOutstandingItemIds", code }]);
    expect(await resolve(done.session.id, FIRST)).toMatchObject({
      unchanged: { resolvedOutstandingItemIds: { [code]: [0] } },
    });
  });
});

describe("an item a cleanup request holds", () => {
  it("is counted when the list leaves it out, and stays open", async () => {
    const { c, itemOf, save, patch } = await world();
    const { session } = await save("source", LISTED);
    await c.agent("work_request_outstanding_cleanup", { projectRoot: c.root });
    const receipt = await patch(session.id, [], "clear");
    expect(receipt.outstandingItems).toEqual({ created: 0, retained: 0, reworded: 0, notNeeded: 0, held: 2 });
    expect((await itemOf(FIRST)).status).toBe("pending");
    // They left the list with that write, so the next one leaves nothing out.
    expect(await patch(session.id, [], "again")).not.toHaveProperty("outstandingItems");
  });

  it("is counted by the completion of a start record, and by its repeat", async () => {
    const { c, save } = await world();
    await save("work", { ...started, ...LISTED });
    await c.agent("work_request_outstanding_cleanup", { projectRoot: c.root });
    const done = await save("work");
    expect(done.counts).toMatchObject({ held: 2 });
    expect(done.counts).not.toHaveProperty("notNeeded");
    expect((await save("work")).counts).toEqual(done.counts);
  });
});
