import { describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { carry, entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const record = async (c: EntryComputer, title: string, supersedesId?: string): Promise<string> => {
  tick();
  const input = { projectRoot: c.root, idempotencyKey: title, kind: "pattern", title, body: `${title}.` };
  return (await c.agent("work_record_knowledge", { ...input, ...(supersedesId ? { supersedesId } : {}) })).knowledge.id;
};
const reminders = async (c: EntryComputer): Promise<Answered[]> => {
  const { items } = await c.person("GET", `/attention?projectId=${await c.projectId()}&kind=knowledge`);
  return items.filter((item: Answered) => item.reason === "forked");
};
/** The other rules an Agent is told of beside each active rule. */
const besides = async (c: EntryComputer): Promise<Record<string, string[]>> => {
  const { items } = await c.agent("work_search_knowledge", { projectRoot: c.root });
  return Object.fromEntries(items.map((item: Answered) => [item.id, item.forkedWith?.ids ?? []]));
};

/** Two computers that each replaced one shared rule while apart, after an import each way. */
async function apart() {
  const [a, b] = [await entryComputer(), await entryComputer({ tracked: false })];
  const rule = await record(a, "Prune");
  await carry(a, b);
  const x = await record(a, "Prune in winter", rule);
  const y = await record(b, "Prune in summer", rule);
  await carry(a, b);
  await carry(b, a);
  for (const c of [a, b]) buildProjections(c.store);
  return { a, b, rule, x, y };
}

describe("one rule replaced on two computers (#722)", () => {
  it("keeps both replacements active and tells the person and the Agent of both, on both computers", async () => {
    const { a, b, rule, x, y } = await apart();
    for (const c of [a, b]) {
      expect((await c.knowledge("active")).map((item) => item.id).sort()).toEqual([x, y].sort());
      expect((await c.knowledge("archived")).map((item) => item.id)).toEqual([rule]);
      expect(await reminders(c)).toMatchObject([{ sourceId: rule, count: 2 }]);
      expect(await besides(c)).toEqual({ [x]: [y], [y]: [x] });
    }
  });

  it("asks neither computer once a person keeps both, and asks again about a new branch", async () => {
    const { a, b, rule, x, y } = await apart();
    tick();
    const kept = await a.person("POST", `/knowledge/${rule}/fork/keep`, { projectRoot: a.root, ruleIds: [x, y] });
    expect(kept).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: false });
    await carry(a, b);
    for (const c of [a, b]) {
      buildProjections(c.store);
      expect(await reminders(c)).toEqual([]);
      expect(await besides(c)).toEqual({ [x]: [], [y]: [] });
    }
    const z = await record(b, "Prune in spring", rule);
    await carry(b, a);
    for (const c of [a, b]) {
      buildProjections(c.store);
      expect(await reminders(c)).toMatchObject([{ sourceId: rule, count: 3 }]);
      expect((await besides(c))[z]?.sort()).toEqual([x, y].sort());
    }
  });
});
