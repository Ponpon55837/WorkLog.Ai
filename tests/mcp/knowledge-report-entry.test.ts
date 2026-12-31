import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { carry, entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const PATH = "src/fixture.ts";
let c: EntryComputer;

const record = async (key: string): Promise<string> => {
  const input = { projectRoot: c.root, idempotencyKey: key, kind: "gotcha", title: key, body: "A fictional rule." };
  return (await c.agent("work_record_knowledge", { ...input, appliesTo: [PATH] })).knowledge.id;
};
const work = async (key: string, more: object = {}): Promise<string> => {
  tick();
  return c.finalize(key, more);
};
const report = (sessionId: string, list: object, at = c): Promise<Answered> => {
  tick();
  return at.agent("work_update_session_metadata", { sessionId, ...list });
};
const setVoided = async (id: string, voided: boolean): Promise<void> => {
  tick();
  expect(await c.person("PATCH", `/sessions/${id}/void`, { voided, reason: "Recorded by mistake." })).toMatchObject({
    session: { id },
  });
};
/** `seenContradictions`: the reports against it that the page showed; a confirmation settles no other. */
const confirm = async (id: string, seenContradictions: string[] = []): Promise<void> => {
  tick();
  await c.person("PATCH", `/knowledge/${id}`, { projectRoot: c.root, confirm: true, seenContradictions });
};

/** What every reader is told of one rule: the page's list, an Agent's search, the history. */
async function told(id: string, at = c) {
  const of = (items: Answered[]) => {
    const { evidence, review, possiblyStale, lastConfirmedSessionId } = items.find((item) => item.id === id)!;
    return {
      confirmed: evidence?.confirmed ?? 0,
      contradicted: evidence?.contradicted ?? 0,
      review: review?.reason ?? null,
      stale: possiblyStale?.sessionId ?? null,
      by: lastConfirmedSessionId ?? null,
    };
  };
  const listed = of(await at.knowledge("active"));
  const search = await at.agent("work_search_knowledge", { projectRoot: at.root });
  const history = await at.agent("work_get_knowledge_history", { projectRoot: at.root, knowledgeId: id });
  const pending = await at.person("GET", `/agent-review-pending?${at.project}`);
  expect(of(search.items)).toEqual(listed);
  expect(of([history.knowledge])).toEqual(listed);
  const inDoubt = listed.review !== null || listed.stale !== null;
  expect(pending.projects[0]?.knowledgeCount ?? 0).toBe(inDoubt ? 1 : 0);
  return listed;
}

beforeEach(async () => {
  c = await entryComputer();
  buildProjections(c.store);
});

describe("a voided Session's reports (#603)", () => {
  it("gives back the change its confirmation hid, and restoring takes it away again", async () => {
    const rule = await record("rule");
    const change = await work("change", { changedFiles: [PATH] });
    expect(await told(rule)).toMatchObject({ stale: change, confirmed: 0 });
    const applied = await work("applied", { appliedKnowledgeIds: [rule] });
    expect(await told(rule)).toMatchObject({ stale: null, confirmed: 1, by: applied });
    await setVoided(applied, true);
    expect(await told(rule)).toMatchObject({ stale: change, confirmed: 0, by: null });
    await setVoided(applied, false);
    expect(await told(rule)).toMatchObject({ stale: null, confirmed: 1, by: applied });
  });

  it.each(["another Session", "a person"])("keeps the confirmation of %s", async (who) => {
    const rule = await record("rule");
    await work("change", { changedFiles: [PATH] });
    const other = who === "a person" ? (await confirm(rule), null) : await work("b", { appliedKnowledgeIds: [rule] });
    await setVoided(await work("applied", { appliedKnowledgeIds: [rule] }), true);
    expect(await told(rule)).toMatchObject({ stale: null, confirmed: 1, by: other });
  });

  it("withdraws its contradiction, and leaves another Session's", async () => {
    const rule = await record("rule");
    const one = await work("one", { contradictedKnowledgeIds: [rule] });
    const two = await work("two", { contradictedKnowledgeIds: [rule] });
    await setVoided(one, true);
    expect(await told(rule)).toMatchObject({ review: "contradicted", contradicted: 1 });
    await setVoided(two, true);
    expect(await told(rule)).toMatchObject({ review: null, contradicted: 0 });
    await setVoided(two, false);
    expect(await told(rule)).toMatchObject({ review: "contradicted", contradicted: 1 });
  });

  it("keeps the reports and the void in the history", async () => {
    const rule = await record("rule");
    const doubt = await work("doubt", { contradictedKnowledgeIds: [rule] });
    await setVoided(doubt, true);
    const history = await c.agent("work_get_knowledge_history", { projectRoot: c.root, knowledgeId: rule });
    expect(JSON.stringify(history)).toContain(doubt);
    expect((await c.person("GET", `/sessions/${doubt}`)).session).toMatchObject({
      voided: { reason: "Recorded by mistake." },
    });
  });

  it("reads the same on the computer that imports the void", async () => {
    const rule = await record("rule");
    await work("change", { changedFiles: [PATH] });
    await setVoided(await work("applied", { appliedKnowledgeIds: [rule] }), true);
    await setVoided(await work("doubt", { contradictedKnowledgeIds: [rule] }), true);
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    buildProjections(other.store);
    expect(await told(rule, other)).toEqual(await told(rule));
    expect(await told(rule, other)).toMatchObject({ confirmed: 0, contradicted: 0, review: null });
  });

  it.each([true, false])(
    "a convention of another computer outlasts a file only if its contradiction is voided: %s",
    async (voided) => {
      const rule = await record("rule");
      await c.person("PUT", `/knowledge/${rule}/convention`, { projectRoot: c.root, confirmed: true });
      const other = await entryComputer({ tracked: false });
      const isConvention = async () => (await other.knowledge("active"))[0]!.conventionConfirmedAt !== undefined;
      await carry(c, other);
      expect(await isConvention()).toBe(true);
      const doubt = await work("doubt", { contradictedKnowledgeIds: [rule] });
      if (voided) await setVoided(doubt, true);
      const { conventionsWithdrawn } = await carry(c, other);
      expect([await isConvention(), conventionsWithdrawn]).toEqual([voided, voided ? undefined : 1]);
    },
  );
});

describe("a Session that takes its report back (#623)", () => {
  const DIRECTIONS = [
    ["applied", "contradicted", { confirmed: 0, contradicted: 1, review: "contradicted" }],
    ["contradicted", "applied", { confirmed: 1, contradicted: 0, review: null }],
  ] as const;

  it.each(DIRECTIONS)("%s then %s: the later one counts, whatever is sent again", async (first, later, now) => {
    const rule = await record("rule");
    const session = await work("work", { [`${first}KnowledgeIds`]: [rule] });
    const answer = await report(session, { [`${later}KnowledgeIds`]: [rule] });
    expect(answer.knowledgeFeedback).toEqual({ applied: 0, contradicted: 0, [later]: 1 });
    expect(answer.knowledgeWarnings).toBeDefined();
    expect(await told(rule)).toMatchObject(now);
    const before = (await c.knowledgeHistory(rule)).length;
    for (const kind of [later, first]) await report(session, { [`${kind}KnowledgeIds`]: [rule] });
    expect(await told(rule)).toMatchObject(now);
    expect(await c.knowledgeHistory(rule)).toHaveLength(before);
  });

  it.each(DIRECTIONS)(
    "%s then %s: the other computer reads the same, and the old file brings nothing back",
    async (first, later, now) => {
      const rule = await record("rule");
      const session = await work("work", { [`${first}KnowledgeIds`]: [rule] });
      const other = await entryComputer({ tracked: false });
      await carry(c, other);
      buildProjections(other.store);
      await report(session, { [`${later}KnowledgeIds`]: [rule] });
      await carry(other, c);
      expect(await told(rule)).toMatchObject(now);
      await carry(c, other);
      expect(await told(rule, other)).toMatchObject(now);
    },
  );

  it("asks for a review where two computers each heard the opposite", async () => {
    const rule = await record("rule");
    const session = await work("work");
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    buildProjections(other.store);
    await report(session, { appliedKnowledgeIds: [rule] });
    await report(session, { contradictedKnowledgeIds: [rule] }, other);
    await carry(c, other);
    await carry(other, c);
    expect(await told(rule)).toMatchObject({ review: "contradicted", confirmed: 0 });
    expect(await told(rule, other)).toEqual(await told(rule));
  });

  it("leaves a newer confirmation by a person in force", async () => {
    const rule = await record("rule");
    const session = await work("work", { appliedKnowledgeIds: [rule] });
    await report(session, { contradictedKnowledgeIds: [rule] });
    await confirm(rule, [session]);
    expect(await told(rule)).toMatchObject({ review: null, contradicted: 1 });
  });

  it("settles two Sessions of one completion time the same in either order", async () => {
    const answers = [];
    for (const order of [
      ["applied", "contradicted"],
      ["contradicted", "applied"],
    ]) {
      const rule = await record(order.join());
      tick();
      for (const kind of order) await c.finalize(`${order.join()}-${kind}`, { [`${kind}KnowledgeIds`]: [rule] });
      const { items } = await c.agent("work_search_knowledge", { projectRoot: c.root });
      const { evidence, review } = items.find((item: Answered) => item.id === rule);
      answers.push([evidence.confirmed, evidence.contradicted, review?.reason ?? null]);
    }
    expect(answers[1]).toEqual(answers[0]);
  });
});
