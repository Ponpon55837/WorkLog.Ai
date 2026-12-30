import { describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { carry, entryComputer, tick, type EntryComputer } from "../helpers/entry-computer.js";

const inForce = async (c: EntryComputer) => (await c.knowledge("active")).map((item) => item.id as string).sort();
const historyOf = (c: EntryComputer, ids: string[]) => Promise.all(ids.map((id) => c.knowledgeHistory(id)));

/** The two ways to restore an item: an Agent's tool and a person's button. */
const RESTORES = {
  MCP: (c: EntryComputer, id: string) =>
    c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId: id, status: "active" }),
  REST: (c: EntryComputer, id: string) =>
    c.person("PATCH", `/knowledge/${id}`, { projectRoot: c.root, status: "active" }),
};
type Entry = keyof typeof RESTORES;
const ENTRIES = Object.keys(RESTORES) as Entry[];

async function record(c: EntryComputer, title: string, supersedesId?: string): Promise<string> {
  tick();
  const answer = await c.agent("work_record_knowledge", {
    projectRoot: c.root,
    idempotencyKey: title,
    kind: "gotcha",
    title: `Pruning rule ${title}`,
    body: `Fictional rule ${title}.`,
    appliesTo: ["src/**"],
    ...(supersedesId ? { supersedesId } : {}),
  });
  expect(answer.outcome).toBe("knowledge_recorded");
  return answer.knowledge.id as string;
}

async function archive(c: EntryComputer, id: string) {
  tick();
  await c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId: id, status: "archived" });
}

/** A, replaced by B, replaced by C; only C is active. */
async function chain() {
  const c = await entryComputer();
  const a = await record(c, "A");
  const b = await record(c, "B", a);
  return { c, a, b, last: await record(c, "C", b) };
}

async function refused(c: EntryComputer, entry: Entry, id: string, successorId: string, others: string[]) {
  const [active, history] = [await inForce(c), await historyOf(c, [id, successorId, ...others])];
  tick();
  expect(await RESTORES[entry](c, id)).toMatchObject({
    outcome: "rejected",
    reason: "superseded_by_active",
    successorId,
  });
  expect(await inForce(c)).toEqual(active);
  expect(await historyOf(c, [id, successorId, ...others])).toEqual(history);
}

describe.each(ENTRIES)("restoring a replaced Knowledge item over %s", (entry) => {
  it("is refused for the direct and the indirect predecessor of an active one", async () => {
    const { c, a, b, last } = await chain();
    await refused(c, entry, b, last, [a]);
    await refused(c, entry, a, last, [b]);
    expect(await inForce(c)).toEqual([last]);
    buildProjections(c.store);
    const recalled = JSON.stringify(await c.agent("work_recall", { projectRoot: c.root, query: "Pruning rule" }));
    expect([a, b, last].map((id) => recalled.includes(id))).toEqual([false, false, true]);
  });

  it("is allowed once every successor is archived, beside an unrelated active one", async () => {
    const { c, a, last } = await chain();
    const unrelated = await record(c, "Unrelated");
    await archive(c, last);
    tick();
    await RESTORES[entry](c, a);
    expect(await inForce(c)).toEqual([a, unrelated].sort());
  });

  it("is refused while any branch of its successors has an active one", async () => {
    const { c, a, b, last } = await chain();
    await archive(c, last);
    const branch = await record(c, "D", a);
    await refused(c, entry, a, branch, [b, last]);
    // The other branch is not a predecessor of D.
    await RESTORES[entry](c, b);
    expect(await inForce(c)).toEqual([b, branch].sort());
  });

  it("is refused where another computer's file brought the successors", async () => {
    const c = await entryComputer();
    const a = await record(c, "A");
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    const b = await record(other, "B", a);
    const last = await record(other, "C", b);
    await carry(other, c);
    expect(await inForce(c)).toEqual([last]);
    await refused(c, entry, a, last, [b]);
    await refused(c, entry, b, last, [a]);
  });
});
