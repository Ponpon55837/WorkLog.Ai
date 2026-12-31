// Round two of the red team of #747: a call sent again answers as the first did, in whatever form its text was sent.
import { describe, expect, it } from "vitest";
import { importChoosing } from "../../helpers/import-choices.js";
import {
  carry,
  editSession,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../../helpers/entry-computer.js";

const told = (answer: Answered) => ({
  replaced: (answer.replaced?.items ?? []).map(({ field }: Answered) => field),
  codes: (answer.notes?.items ?? []).map(({ code }: Answered) => code).sort(),
});
async function twice(c: EntryComputer, operation: string, input: object) {
  tick();
  const first = told(await c.agent(operation, input));
  tick();
  return [first, told(await c.agent(operation, input))];
}
const theirs = {
  title: "Theirs",
  summary: "Theirs.",
  workSummary: {
    outcomes: ["Their outcome"],
    decisions: ["Their decision"],
    verification: ["Their check"],
    scope: ["Their scope"],
    nextSteps: ["Their step"],
  },
  verification: { status: "failed", summary: "Theirs" },
};
/** A finished record of an Agent whose every text a person wrote over. */
async function world() {
  const c = await entryComputer();
  const id = await c.finalize("work", workSummary({ nextSteps: ["Paint the gate"] }));
  await editSession(c, id, theirs);
  return { c, id };
}
const SECTIONS: Record<string, object> = {
  "spaces around an item": { outcomes: ["  The gate holds.  "] },
  "an item twice": { outcomes: ["The gate holds.", "The gate holds."] },
  "decisions with places": {
    decisions: [{ text: "Keep it shut.", origin: "user_requested", places: [{ place: "The gate" }] }],
  },
  "decisions with spaces": { decisions: [{ text: " Keep it shut. ", origin: "agent_autonomous" }] },
  "two sections": { outcomes: ["The gate holds."], scope: ["The yard"] },
  "a next step with spaces": { nextSteps: [" Oil the hinge "] },
  "an empty list": { outcomes: [] },
  "a masked value": { outcomes: [`token ${"ghp_"}abcdefghijklmnopqrstuvwxyz0123456789 found`] },
  "line ends": { outcomes: ["The gate\r\nholds."] },
};

describe("a work summary sent again", () => {
  it.each(Object.entries(SECTIONS))("tells the same: %s", async (_name, sections) => {
    const { c, id } = await world();
    const sent = { sessionId: id, idempotencyKey: "u", mode: "patch", workSummary: sections };
    const [first, again] = await twice(c, "work_update_session_work_summary", sent);
    expect(first!.replaced.length).toBeGreaterThan(0);
    expect(again).toEqual(first);
  });
  it("tells the same: the whole summary", async () => {
    const { c, id } = await world();
    const all = workSummary({ outcomes: ["The gate holds."] });
    const sent = { sessionId: id, idempotencyKey: "u", mode: "replace", ...all };
    const [first, again] = await twice(c, "work_update_session_work_summary", sent);
    expect(first!.replaced).toHaveLength(5);
    expect(again).toEqual(first);
  });
});

const TEXTS = {
  "spaces around": "  The gate holds.  ",
  "a masked value": `token ${"ghp_"}abcdefghijklmnopqrstuvwxyz0123456789 found`,
  "line ends": "The gate\r\nholds.",
  "a composed letter": "Cafe\u0301 gate",
};
describe("a text sent again", () => {
  it.each(Object.entries(TEXTS))("tells the same of a summary: %s", async (_name, summary) => {
    const { c, id } = await world();
    const sent = { sessionId: id, idempotencyKey: "s", summary };
    const [first, again] = await twice(c, "work_update_session_summary", sent);
    expect(first!.replaced).toEqual(["summary"]);
    expect(again).toEqual(first);
  });
  it.each(Object.entries(TEXTS))("tells the same of a title: %s", async (_name, title) => {
    const { c, id } = await world();
    const [first, again] = await twice(c, "work_update_session_title", { sessionId: id, title });
    expect(first!.replaced).toEqual(["title"]);
    expect(again).toEqual(first);
  });
  it.each(Object.entries(TEXTS))("tells the same of a verification: %s", async (_name, summary) => {
    const { c, id } = await world();
    const sent = { sessionId: id, verification: { summary, status: "passed" } };
    const [first, again] = await twice(c, "work_update_session_metadata", sent);
    expect(first!.replaced).toEqual(["verification"]);
    expect(again).toEqual(first);
  });
  it.each(Object.entries(TEXTS))("tells the same of a Knowledge body: %s", async (_name, body) => {
    const { c } = await world();
    const made = { projectRoot: c.root, idempotencyKey: "k", kind: "gotcha", title: "Gate", body: "Agent's" };
    const { knowledge } = await c.agent("work_record_knowledge", made);
    tick();
    const person = { projectRoot: c.root, body: "Theirs", tags: ["theirs"] };
    await c.person("PATCH", `/knowledge/${knowledge.id}`, person);
    const sent = { projectRoot: c.root, knowledgeId: knowledge.id, body, tags: [" Gate ", "gate"] };
    const [first, again] = await twice(c, "work_update_knowledge", sent);
    expect(first!.replaced.sort()).toEqual(["body", "tags"]);
    expect(again!.replaced.sort()).toEqual(first!.replaced);
    expect(again!.codes).toEqual(first!.codes);
  });
});

describe("an Agent's own text", () => {
  // An import drops the mark that the field was told of nothing.
  it("is no loss of a person's after a file was taken in: the verification sent again", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", { verification: { status: "failed", summary: "One" } });
    const sent = { sessionId: id, verification: { status: "passed", summary: "Two" } };
    tick();
    expect(told(await c.agent("work_update_session_metadata", sent)).replaced).toEqual([]);
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    await editSession(other, id, { title: "Theirs" });
    await carry(other, c);
    expect(told(await c.agent("work_update_session_metadata", sent)).replaced).toEqual([]);
  });
  // The last row of the verification's own history is not the last write of the Session.
  it("is not told as the person's long after, when other writes came between: the verification", async () => {
    const { c, id } = await world();
    const sent = { sessionId: id, verification: { status: "passed", summary: "Two" } };
    tick();
    expect(told(await c.agent("work_update_session_metadata", sent)).replaced).toEqual(["verification"]);
    await editSession(c, id, { title: "Theirs again" });
    tick();
    expect(told(await c.agent("work_update_session_metadata", sent)).replaced).toEqual([]);
  });
});

/** Two computers with one Knowledge item of an Agent, and the calls that write it. */
async function pairWithKnowledge() {
  const one = await entryComputer();
  const made = { projectRoot: one.root, idempotencyKey: "k", kind: "gotcha", title: "Gate", body: "First.", tags: [] };
  const { knowledge } = await one.agent("work_record_knowledge", made);
  const two = await entryComputer({ tracked: false });
  await carry(one, two);
  const agent = (c: EntryComputer, fields: object) => {
    tick();
    return c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId: knowledge.id, ...fields });
  };
  const person = async (c: EntryComputer, fields: object) => {
    tick();
    const saved = await c.person("PATCH", `/knowledge/${knowledge.id}`, { projectRoot: c.root, ...fields });
    expect(saved.outcome).toBe("knowledge_updated");
  };
  /** `to` takes in the file of `from` and answers every difference with its own copy, or with the file's. */
  const take = (to: EntryComputer, from: EntryComputer, side: "local" | "file") => {
    tick();
    const bundle = from.store.exportProjectData({ projectIds: [from.store.listProjects()[0]!.id] });
    importChoosing(to.store, { bundle, strategy: "newer-wins", remap: [{ from: from.root, to: to.root }] }, side);
    to.store.updateProject(to.store.listProjects()[0]!.id, { status: "tracked" });
    tick();
  };
  return { one, two, agent, person, take };
}

// Neither `sequence`, which each computer counts for itself, nor `occurred_at`, by its own clock, says who wrote last.
describe("whose the text of a Knowledge item is, once the histories of two computers are one", () => {
  const same = { tags: ["gate"], title: "The gate sticks", kind: "decision" };
  const other = { tags: ["yard"], title: "Hinge", kind: "procedure" };
  const CASES = (["tags", "title", "kind"] as const).flatMap((field) =>
    (["local", "file"] as const).flatMap((side) =>
      (["the person", "the Agent"] as const).map((last) => ({ field, side, last })),
    ),
  );
  it.each(CASES)(
    "is the person's who wrote it, though an Agent wrote the same: $field, $side, $last last",
    async (at) => {
      const { one, two, agent, person, take } = await pairWithKnowledge();
      // The Agent of the other computer writes twice, so its last row has the larger number.
      await agent(one, { body: "Second." });
      const writes = [
        () => agent(one, { [at.field]: same[at.field] }),
        () => person(two, { [at.field]: same[at.field] }),
      ];
      for (const write of at.last === "the person" ? writes : writes.reverse()) await write();
      take(two, one, at.side);
      expect(told(await agent(two, { [at.field]: other[at.field] })).replaced).toEqual([at.field]);
    },
  );
  it("stays the Agent's where no person wrote anything", async () => {
    const { one, two, agent, take } = await pairWithKnowledge();
    await agent(one, { body: "Second." });
    await agent(two, { body: "Other." });
    take(two, one, "local");
    expect(told(await agent(two, { body: "Third." })).replaced).toEqual([]);
  });
});
