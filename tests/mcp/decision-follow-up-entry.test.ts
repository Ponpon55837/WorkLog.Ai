// A decision's places from the save an Agent makes to the list that answers what is still to do, through the tools.
import { describe, expect, it } from "vitest";
import { entryComputer, tick, workSummary, type Answered } from "../helpers/entry-computer.js";

const LIST = "work_list_decisions";
const WEB = "Give the web list its total";
const AGENT = "Give the Agent list its total";
const user = (text: string, more: object = {}) => ({ text, origin: "user_requested", ...more });
const itemsOf = (answer: Answered) => answer.items as Answered[];

describe("what is left of a user's decision", () => {
  it("is asked for after a save that leaves it out, and read back once it is said", async () => {
    const c = await entryComputer();
    const decisions = [user("Show the true total."), user("Keep words plain.", { places: [], rule: true })];
    const save = () =>
      c.agent("work_finalize_session", {
        projectRoot: c.root,
        idempotencyKey: "save",
        title: "Totals",
        summary: "Fictional work.",
        changedFiles: [],
        verification: { status: "passed" },
        ...workSummary({ decisions, nextSteps: [AGENT] }),
      });
    const saved = await save();
    expect(saved).toMatchObject({ outcome: "finalized", next: expect.arrayContaining(["decisions_unsaid"]) });
    const id = saved.session.id as string;

    tick();
    const patch = (idempotencyKey: string, summary: object) =>
      c.agent("work_update_session_work_summary", {
        sessionId: id,
        idempotencyKey,
        mode: "patch",
        workSummary: summary,
      });
    const places = [{ place: "The web list" }, { place: "The Agent list", nextStep: 0 }];
    const said = await patch("said", {
      decisions: [user("Show the true total.", { places }), decisions[1]],
      nextSteps: [AGENT],
    });
    expect(said).toMatchObject({ outcome: "work_summary_updated" });
    expect(said).not.toHaveProperty("decisionsUnsaid");
    const again = await save();
    expect(again.duplicate).toBe(true);
    expect(again.next ?? []).not.toContain("decisions_unsaid");

    const open = await c.agent(LIST, { projectRoot: c.root, followUp: "open" });
    expect(open).toMatchObject({ total: 1, followUpCounts: { open: 1, rule: 1, unknown: 0, done: 0, not_needed: 0 } });
    expect(itemsOf(open)[0]!.followUp).toEqual({
      state: "open",
      left: [{ state: "open", itemId: expect.any(String), text: AGENT }],
    });

    tick();
    expect(await patch("one more", { nextSteps: [AGENT, WEB] })).toMatchObject({ decisionsUnsaid: [0, 1] });
    // The item it is known to have left still says more than the part nobody spoke for.
    const after = await c.agent(LIST, { projectRoot: c.root, origin: "user_requested" });
    expect(after).toMatchObject({ total: 2, followUpCounts: { open: 1, unknown: 1, rule: 0 } });
  });

  it("asks who made a decision sent as text, then whether files the work changed are every place, then nothing", async () => {
    const c = await entryComputer();
    const text = "Show the true total.";
    const saved = await c.agent("work_finalize_session", {
      projectRoot: c.root,
      idempotencyKey: "save",
      title: "Totals",
      summary: "Fictional work.",
      changedFiles: ["src/web-list.ts"],
      verification: { status: "passed" },
      ...workSummary({ decisions: [text], nextSteps: [] }),
    });
    const items = [{ index: 0, text }];
    expect(saved.originUnsaid).toEqual({ question: expect.stringMatching(/^Did the user ask for it\?/), items });
    expect(saved).not.toHaveProperty("placesAllChanged");
    const patch = (idempotencyKey: string, decisions: unknown[]) =>
      c.agent("work_update_session_work_summary", {
        sessionId: saved.session.id,
        idempotencyKey,
        mode: "patch",
        workSummary: { decisions },
      });
    const told = [user(text, { places: [{ place: "src/web-list.ts" }] })];
    const first = await patch("told", told);
    expect(first.placesAllChanged).toEqual({ question: expect.stringMatching(/^Every place you listed/), items });
    expect(first).not.toHaveProperty("originUnsaid");
    const second = await patch("searched", told);
    expect(second.outcome).toBe("work_summary_updated");
    for (const key of ["originUnsaid", "placesAllChanged", "decisionsUnsaid"]) expect(second).not.toHaveProperty(key);
  });

  it("gives a person the same states and counts", async () => {
    const c = await entryComputer();
    await c.finalize(
      "save",
      workSummary({
        decisions: [user("Show the true total."), user("Keep it short.", { places: [{ place: "The list" }] })],
        nextSteps: [],
      }),
    );
    const person = await c.person("GET", "/session-decisions?followUp=done");
    expect(person).toMatchObject({ total: 1, followUpCounts: { done: 1, doneSelfReported: 1, unknown: 1 } });
    expect(itemsOf(person)[0]!.followUp).toEqual({ state: "done", selfReported: true, parts: [] });
    const refused = await c.person("GET", "/session-decisions?followUp=finished");
    expect(refused.outcome).not.toBe("session_decisions");
  });
});

describe("a decision done on a Session whose verification failed", () => {
  it("is marked for an Agent and for a person", async () => {
    const c = await entryComputer();
    const places = [{ place: "The list" }];
    await c.finalize("save", {
      ...workSummary({ decisions: [user("Keep it short.", { places })] }),
      verification: { status: "failed" },
    });
    const mark = { state: "done", selfReported: true, sourceState: "verification_failed" };
    expect(itemsOf(await c.agent(LIST, { projectRoot: c.root }))[0]!.followUp).toEqual(mark);
    const person = await c.person("GET", "/session-decisions?followUp=done");
    expect(itemsOf(person)[0]!.followUp).toEqual({ ...mark, parts: [] });
  });
});

describe("a next step taken off the list", () => {
  const STEPS = [WEB, AGENT];
  async function saved() {
    const c = await entryComputer();
    const id = await c.finalize("save", workSummary({ decisions: [], nextSteps: STEPS }));
    let writes = 0;
    const update = (more: object) =>
      c.agent("work_update_session_work_summary", { sessionId: id, idempotencyKey: `u${(writes += 1)}`, ...more });
    const list = (nextSteps: string[]) => update({ mode: "patch", workSummary: { nextSteps } });
    /** The item of these words, in the one list that has it. */
    const itemOf = async (text: string) => {
      const lists = ["pending", "completed", "not_needed"].map((status) =>
        c.person("GET", `/outstanding-items?status=${status}`),
      );
      return (await Promise.all(lists)).flatMap(itemsOf).find((item) => item.text === text)!;
    };
    const resolve = async (text: string) =>
      c.agent("work_resolve_outstanding_items", {
        sessionId: id,
        resolvedOutstandingItemIds: [(await itemOf(text)).id],
      });
    return { update, list, itemOf, resolve };
  }

  it.each<[string, object, string[]]>([
    ["one of them", { mode: "patch", workSummary: { nextSteps: [AGENT] } }, [WEB]],
    ["all of them", { mode: "patch", workSummary: { nextSteps: [] } }, STEPS],
    ["all, in a summary sent whole", { mode: "replace", ...workSummary({ decisions: [], nextSteps: [] }) }, STEPS],
  ])("is told as not needed, not as done: %s", async (_what, more, gone) => {
    const { update, itemOf } = await saved();
    const receipt = await update(more);
    expect(receipt.outstandingItems).toEqual({
      created: 0,
      retained: STEPS.length - gone.length,
      reworded: 0,
      notNeeded: gone.length,
    });
    for (const text of gone) expect((await itemOf(text)).status).toBe("not_needed");
  });

  it("stays completed where it was closed first, and cannot be closed after until it is put back", async () => {
    const { list, itemOf, resolve } = await saved();
    await resolve(WEB);
    expect((await list([AGENT])).outstandingItems).toBeUndefined();
    expect((await itemOf(WEB)).status).toBe("completed");

    await list([]);
    expect(JSON.stringify(await resolve(AGENT))).toContain("already_not_needed");
    expect((await itemOf(AGENT)).status).toBe("not_needed");
    await list([AGENT]);
    await resolve(AGENT);
    expect((await list([])).outstandingItems).toBeUndefined();
    expect((await itemOf(AGENT)).status).toBe("completed");
  });
});
