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
