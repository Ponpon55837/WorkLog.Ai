// Red team of #747: one state at every entry, and a contract that still says which requests are taken.
import { describe, expect, it } from "vitest";
import { entryComputer, tick, workSummary, type Answered } from "../helpers/entry-computer.js";

const STATES = ["open", "unknown", "done", "not_needed", "rule"] as const;
const user = (text: string, more: object = {}) => ({ text, origin: "user_requested", ...more });
const open = (...steps: number[]) => ({ places: steps.map((nextStep) => ({ place: `Place ${nextStep}`, nextStep })) });
const DONE = { places: [{ place: "The list" }] };
const brief = ({ state, selfReported }: Answered) => (selfReported ? `${state} on its own word` : state);

async function filled() {
  const c = await entryComputer();
  const steps = ["Prune the pears", "Label every shed", "Water both beds", "Paint one gate"];
  const decisions = [
    user("Leaves pruning.", open(0)),
    user("Leaves labels.", open(1)),
    user("Leaves beds.", open(2)),
    user("Leaves the gate.", open(3)),
    user("Is finished.", DONE),
    user("Goes on.", { places: [], rule: true }),
    user("Says nothing."),
    { text: "An Agent's own.", origin: "agent_autonomous", ...open(0) },
  ];
  const first = await c.finalize("first", workSummary({ decisions, nextSteps: steps }));
  tick();
  const items = (await c.agent("work_list_outstanding_items", { projectRoot: c.root })).items as Answered[];
  const id = (text: string) => items.find((item) => item.text === text)!.id as string;
  await c.finalize("second", { resolvedOutstandingItemIds: [id(steps[1]!)] });
  tick();
  await c.agent("work_resolve_outstanding_items", { sessionId: first, resolvedOutstandingItemIds: [id(steps[2]!)] });
  tick();
  await c.person("PATCH", `/outstanding-items/${id(steps[3]!)}`, { status: "not_needed" });
  return { c, first };
}

describe("one decision", () => {
  it("has one state in the list, its Session, and at both entries, and the counts add up", async () => {
    const { c, first } = await filled();
    const expected = {
      "Leaves pruning.": "open",
      "Leaves labels.": "done",
      "Leaves beds.": "done on its own word",
      "Leaves the gate.": "not_needed",
      "Is finished.": "done on its own word",
      "Goes on.": "rule",
      "Says nothing.": "unknown",
    };
    const read = (rows: Answered[]) =>
      Object.fromEntries(rows.filter((row) => row.followUp).map((row) => [row.text, brief(row.followUp)]));
    const all = { origin: "user_requested", status: "all" };
    const agent = await c.agent("work_list_decisions", { projectRoot: c.root, origin: "user_requested" });
    const person = await c.person("GET", `/session-decisions?${new URLSearchParams(all)}`);
    const session = await c.person("GET", `/sessions/${first}`);
    const agentSession = await c.agent("work_get_session", { sessionId: first });
    const inSession = (session.decisions ?? session.session?.decisions) as Answered[];
    expect([read(agent.items), read(person.items), read(inSession)]).toEqual([expected, expected, expected]);
    const shown = JSON.stringify(agentSession).match(/"followUp":\{"state":"[a-z_]+"/g);
    if (shown) expect(shown.length).toBe(Object.keys(expected).length);
    for (const { followUpCounts, total } of [agent, person]) {
      expect(STATES.reduce((sum, state) => sum + followUpCounts[state], 0)).toBe(total);
      expect(followUpCounts).toEqual({ open: 1, done: 3, doneSelfReported: 2, not_needed: 1, rule: 1, unknown: 1 });
    }
    for (const state of STATES) {
      const pages: string[] = [];
      let cursor: string | undefined;
      let total: number | undefined;
      do {
        const input = { projectRoot: c.root, followUp: state, limit: 1, ...(cursor ? { cursor } : {}) };
        const page = await c.agent("work_list_decisions", input);
        total ??= page.total as number;
        pages.push(...(page.items as Answered[]).map((item) => item.text as string));
        cursor = page.completeness?.nextCursor as string | undefined;
      } while (cursor);
      expect([state, total, pages.length]).toEqual([state, agent.followUpCounts[state], agent.followUpCounts[state]]);
    }
  });
});
