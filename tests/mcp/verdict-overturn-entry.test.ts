import { describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { carry, entryComputer, tick, type EntryComputer, type Page } from "../helpers/entry-computer.js";

const statusOf = async (c: EntryComputer, id: string) => {
  for (const status of ["active", "archived"] as const) {
    if ((await c.knowledge(status)).some((item) => item.id === id)) return status;
  }
  return "missing";
};
const setStatus = (c: EntryComputer, id: string, status: string) =>
  c.person("PATCH", `/knowledge/${id}`, { projectRoot: c.root, status });

/** Overturns the verdict as the page does, with what its list shows of the item. */
async function overturn(c: EntryComputer, id: string) {
  const { items } = (await c.person("GET", `/agent-review-knowledge?${c.project}`)) as Page;
  const listed = items.find((item) => item.knowledge.id === id)!;
  return c.person("POST", `/knowledge/${id}/overturn`, {
    projectRoot: c.root,
    expectedRequestId: listed.requestId,
    expectedKnowledgeRevision: listed.knowledgeRevision,
  });
}

/** Knowledge in doubt that an Agent review archived. */
async function archivedByAgent() {
  const c = await entryComputer();
  const recorded = await c.agent("work_record_knowledge", {
    projectRoot: c.root,
    idempotencyKey: "rule",
    kind: "gotcha",
    title: "Rule",
    body: "A fictional rule.",
    appliesTo: ["src/**"],
  });
  const id = recorded.knowledge.id as string;
  tick();
  await c.finalize("doubt", { contradictedKnowledgeIds: [id] });
  buildProjections(c.store);
  const { request } = await c.agent("work_request_agent_review", { projectRoot: c.root, idempotencyKey: "r" });
  const { items } = (await c.agent("work_get_agent_review_context", { requestId: request.id })) as Page;
  await c.agent("work_submit_agent_review_verdicts", {
    requestId: request.id,
    idempotencyKey: "v",
    verdicts: [{ itemKind: "knowledge", itemId: id, seen: items[0]!.seen, verdict: "archive", reason: "Outdated." }],
  });
  expect(await statusOf(c, id)).toBe("archived");
  return { c, id };
}

describe("overturning an Agent's archive over REST", () => {
  it("restores the item while the archive is the Agent's", async () => {
    const { c, id } = await archivedByAgent();
    tick();
    const answer = await overturn(c, id);
    expect(answer).toMatchObject({ outcome: "agent_review_overturned", reviewedKnowledge: { action: "restored" } });
    expect(await statusOf(c, id)).toBe("active");
  });

  it.each([
    ["a minute apart", 60_000],
    ["in one millisecond", 0],
  ])("leaves an item a person restored and archived again, %s", async (_name, gap) => {
    const { c, id } = await archivedByAgent();
    for (const status of ["active", "archived"]) {
      tick(gap);
      await setStatus(c, id, status);
    }
    tick(gap);
    const before = await c.knowledgeHistory(id);
    const answer = await overturn(c, id);
    expect(answer).toMatchObject({ outcome: "agent_review_overturned", reviewedKnowledge: { action: "unchanged" } });
    expect(await statusOf(c, id)).toBe("archived");
    expect(await c.knowledgeHistory(id)).toEqual(before);
  });

  it("leaves it where another computer's file brought the person's archive", async () => {
    const { c, id } = await archivedByAgent();
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    await setStatus(other, id, "active");
    tick();
    await setStatus(other, id, "archived");
    await carry(other, c);
    for (const computer of [c, other]) {
      expect(await overturn(computer, id)).toMatchObject({ reviewedKnowledge: { action: "unchanged" } });
      expect(await statusOf(computer, id)).toBe("archived");
    }
  });
});
