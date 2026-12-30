import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { entryComputer, idsOf, tick, type Answered, type EntryComputer, type Page } from "../helpers/entry-computer.js";

let c: EntryComputer;

beforeEach(async () => {
  c = await entryComputer();
  buildProjections(c.store);
});

const record = async (key: string, more: object = {}): Promise<Answered> => {
  tick();
  return c.agent("work_record_knowledge", {
    projectRoot: c.root,
    idempotencyKey: key,
    kind: "gotcha",
    title: `Rule ${key}`,
    body: `The fictional rule ${key}.`,
    ...more,
  });
};
const update = async (knowledgeId: string, more: object): Promise<Answered> => {
  tick();
  return c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId, ...more });
};
const active = async (): Promise<string[]> => (await c.knowledge("active")).map((item) => item.id as string);

describe("what an Agent settles is bounded by what it was sent (#698)", () => {
  it("does not check a Knowledge page past the last Session its read gave", async () => {
    const page = { projectRoot: c.root, slug: "architecture" };
    const read = async (more: object = {}): Promise<Answered> => {
      tick();
      return c.agent("work_get_knowledge_page_context", { ...page, ...more });
    };
    const work = (key: string) => {
      tick();
      return c.finalize(key, { changedFiles: ["src/a.ts"] });
    };
    const first = await work("first");
    await c.person("POST", "/knowledge-pages/update-requests", page);
    const { reviewToken } = await read();
    const sections = [{ heading: "All", content: "One fact.", sourceSessionIds: [first] }];
    await c.agent("work_save_knowledge_page", { ...page, idempotencyKey: "v1", reviewToken, sections });
    const later: string[] = [];
    for (let index = 0; index < 80; index += 1) later.push(await work(`later-${index}`));

    const review = await read({ reviewOnly: true });
    const through = review.sessions.at(-1).id as string;
    expect(later.indexOf(through)).toBeGreaterThanOrEqual(0);
    expect(later.indexOf(through)).toBeLessThan(79);
    const waiting = async () => (await c.person("GET", `/knowledge-pages?${c.project}`)).items[0].newSessionCount;
    const check = (more: object) => c.agent("work_mark_knowledge_page_checked", { ...page, ...more });
    const token = { reviewToken: review.reviewToken };
    expect(await check({ ...token, throughSessionId: later.at(-1) })).toMatchObject({ outcome: "invalid_cursor" });
    expect((await check({ throughSessionId: later.at(-1) })).outcome).not.toBe("knowledge_page_checked");
    expect(await waiting()).toBe(80);
    expect((await check({ ...token, throughSessionId: through })).outcome).toBe("knowledge_page_checked");
    expect(await waiting()).toBe(79 - later.indexOf(through));
  });

  it("sends a long rule whole, and settles none it did not send", async () => {
    const body = "A long fictional rule. ".repeat(218).trim();
    const ids: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      ids.push((await record(`long-${index}`, { body })).knowledge.id as string);
    }
    tick();
    await c.finalize("doubt", { contradictedKnowledgeIds: ids });
    const { request } = await c.agent("work_request_agent_review", { projectRoot: c.root, idempotencyKey: "r" });
    const { items, completeness } = await c.agent("work_get_agent_review_context", { requestId: request.id });
    expect(items.length).toBeLessThan(ids.length);
    expect(completeness).toMatchObject({ state: "partial", nextCursor: expect.any(String) });
    for (const item of items) expect(item.body).toBe(body);
    const unread = ids.find((id) => !idsOf({ items }).includes(id))!;
    const verdict = { itemKind: "knowledge", verdict: "archive", reason: "Outdated." };
    const { seen } = items[0]!;
    const answer = await c.agent("work_submit_agent_review_verdicts", {
      requestId: request.id,
      idempotencyKey: "v",
      verdicts: [
        { ...verdict, itemId: items[0]!.id, seen },
        { ...verdict, itemId: unread, seen },
      ],
    });
    expect(answer.results).toMatchObject({ applied: [0], not_read: [1] });
    expect(await active()).toContain(unread);
    expect(await active()).not.toContain(items[0]!.id);
  });

  it("asks for what was read before a general tool replaces or archives what a person confirmed", async () => {
    const ids: string[] = [];
    for (const key of ["archived", "replaced"]) {
      const id = (await record(key)).knowledge.id as string;
      ids.push(id);
      tick();
      await c.person("PATCH", `/knowledge/${id}`, { projectRoot: c.root, confirm: true });
    }
    const [archived, replaced] = ids as [string, string];
    expect(await update(archived, { status: "archived" })).toMatchObject({ outcome: "rejected" });
    expect(await update(archived, { body: "Other words." })).toMatchObject({ outcome: "rejected" });
    expect(await record("new", { supersedesId: replaced })).toMatchObject({ outcome: "rejected" });
    expect((await active()).sort()).toEqual([...ids].sort());

    const reviewOf = async (knowledgeId: string) => {
      const { seen } = await c.agent("work_get_knowledge_history", { knowledgeId, view: "current" });
      return { review: { seen, reason: "The fictional file is gone." } };
    };
    expect((await update(archived, { status: "archived", ...(await reviewOf(archived)) })).outcome).toBe(
      "knowledge_updated",
    );
    const supersede = { supersedesId: replaced, ...(await reviewOf(replaced)) };
    expect((await record("new", supersede)).outcome).toBe("knowledge_recorded");
    const { items } = (await c.person("GET", `/agent-review-knowledge?${c.project}`)) as Page;
    expect(items.map((item) => item.knowledge.id).sort()).toEqual([...ids].sort());
  });
});
