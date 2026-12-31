// What voiding a Session leaves behind is counted before and after, and a write to a voided Session says that it is (#747).
import { describe, expect, it } from "vitest";
import { entryComputer, tick, workSummary, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const steps = (...nextSteps: string[]) => workSummary({ nextSteps });
const save = async (c: EntryComputer, key: string, more: object = {}): Promise<Answered> => {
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
const items = async (c: EntryComputer): Promise<Record<string, Answered>> => {
  const pages = await Promise.all(
    ["pending", "completed", "not_needed"].map((status) => c.person("GET", `/outstanding-items?status=${status}`)),
  );
  return Object.fromEntries(pages.flatMap((page) => page.items).map((item: Answered) => [item.text, item]));
};
const impact = async (c: EntryComputer, id: string) =>
  (await c.person("GET", `/sessions/${id}/void-impact`)).outstandingItems;
const setVoid = async (c: EntryComputer, sessionId: string, voided: boolean) => {
  tick();
  return c.agent("work_void_session", { sessionId, voided, reason: "Synthetic reason." });
};
const codesOf = (receipt: Answered) => (receipt.notes?.items ?? []).map(({ code }: Answered) => code);

describe("the pending items of a Session about to be voided", () => {
  it("are counted: its own still to do, and those of others it closed that are closed still", async () => {
    const c = await entryComputer();
    const { session: first } = await save(c, "first", steps("One", "Two", "Three", "Four"));
    const id = async (text: string) => (await items(c))[text]!.id;
    const { session: second } = await save(c, "second", {
      ...steps("Five", "Six"),
      resolvedOutstandingItemIds: [await id("One"), await id("Two")],
      supersededOutstandingItemIds: [await id("Three")],
    });
    expect(await impact(c, first.id)).toEqual({ pending: 1, closed: 0 });
    expect(await impact(c, second.id)).toEqual({ pending: 2, closed: 3 });

    // Opened again, and closed by someone else since: not closed by this Session any more.
    tick();
    await c.person("PATCH", `/outstanding-items/${await id("One")}`, { status: "pending" });
    await c.person("PATCH", `/outstanding-items/${await id("Two")}`, { status: "pending" });
    await save(c, "third", { resolvedOutstandingItemIds: [await id("Two")] });
    // Its own item taken off its list goes with it.
    tick();
    await c.agent("work_update_session_work_summary", {
      sessionId: second.id,
      idempotencyKey: "off",
      mode: "patch",
      workSummary: { nextSteps: ["Five"] },
    });
    const expected = { pending: 1, closed: 1 };
    expect(await impact(c, second.id)).toEqual(expected);

    const voided = await setVoid(c, second.id, true);
    expect(voided.outstandingItems).toEqual(expected);
    expect(codesOf(voided)).toEqual(["closed_items_stay"]);
    expect((await items(c)).Three!.status).toBe("not_needed");
    const repeated = await setVoid(c, second.id, true);
    expect(repeated).toMatchObject({ duplicate: true, outstandingItems: expected });
    expect(codesOf(repeated)).toEqual(["closed_items_stay"]);
    const restored = await setVoid(c, second.id, false);
    expect(restored).not.toHaveProperty("outstandingItems");
    expect(restored).not.toHaveProperty("notes");
  });

  it("say nothing in the receipt where it closed none", async () => {
    const c = await entryComputer();
    const { session } = await save(c, "only", steps("One"));
    const receipt = await setVoid(c, session.id, true);
    expect(receipt.outstandingItems).toEqual({ pending: 1, closed: 0 });
    expect(receipt).not.toHaveProperty("notes");
  });
});

describe("a write to a voided Session", () => {
  const SECTIONS = { outcomes: ["Corrected"], scope: [], decisions: [], verification: [], nextSteps: ["Later"] };
  type Write = (c: EntryComputer, sessionId: string) => Promise<Answered>;
  const WRITES: Record<string, Write> = {
    "a finalize sent again": (c) => save(c, "work"),
    "the completion of a start record": (c) => save(c, "started"),
    title: (c, sessionId) => c.agent("work_update_session_title", { sessionId, title: "Corrected" }),
    summary: (c, sessionId) =>
      c.agent("work_update_session_summary", { sessionId, idempotencyKey: "s", mode: "replace", summary: "Corrected" }),
    "work summary": (c, sessionId) =>
      c.agent("work_update_session_work_summary", {
        sessionId,
        idempotencyKey: "w",
        mode: "replace",
        workSummary: SECTIONS,
      }),
    metadata: (c, sessionId) =>
      c.agent("work_update_session_metadata", { sessionId, verification: { status: "failed", summary: "Corrected" } }),
    link: async (c, sessionId) =>
      c.agent("work_link_sessions", { sessionId, relatedSessionId: (await save(c, "other")).session.id }),
  };

  it.each(Object.entries(WRITES))("is taken and told: %s", async (name, write) => {
    const c = await entryComputer();
    const started = name.includes("start");
    const { session } = await save(
      c,
      started ? "started" : "work",
      started ? { verification: { status: "in_progress" } } : {},
    );
    await setVoid(c, session.id, true);
    tick();
    const receipt = await write(c, session.id);
    expect(receipt.outcome).not.toBe("skipped");
    expect(codesOf(receipt)).toEqual(["voided"]);
    const stored = await c.person("GET", `/sessions/${session.id}`);
    expect(stored.session.voided).toBeDefined();
    if (!["a finalize sent again", "the completion of a start record", "link"].includes(name)) {
      expect(JSON.stringify(stored.session)).toContain("Corrected");
    }
    // Neither the Session nor the step it now has is listed.
    expect((await c.person("GET", "/sessions")).items.map(({ id }: Answered) => id)).not.toContain(session.id);
    expect(Object.keys(await items(c))).not.toContain("Later");
    await setVoid(c, session.id, false);
    if (name === "work summary") expect((await items(c)).Later!.status).toBe("pending");
  });

  it("takes a person's save too", async () => {
    const c = await entryComputer();
    const { session } = await save(c, "work");
    await setVoid(c, session.id, true);
    const { writeRevision } = (await c.person("GET", `/sessions/${session.id}`)).session;
    const edit = { idempotencyKey: "web", title: "Corrected" };
    expect(
      (await c.person("PUT", `/sessions/${session.id}/edits`, { ...edit, baseVersion: writeRevision })).outcome,
    ).toBe("session_edits_saved");
    // An editor opened before the Session was voided is told by its version, as after any other write.
    const other = (await save(c, "other")).session.id as string;
    const before = (await c.person("GET", `/sessions/${other}`)).session.writeRevision;
    await setVoid(c, other, true);
    const late = await c.person("PUT", `/sessions/${other}/edits`, {
      ...edit,
      idempotencyKey: "late",
      baseVersion: before,
    });
    expect(JSON.stringify(late)).toContain("session_edits_stale");
  });
});
