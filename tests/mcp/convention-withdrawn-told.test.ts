// A write that takes a project convention away says so, and so does one after which it stays away (#747).
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { entryComputer, tick, workSummary, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const finalize = async (c: EntryComputer, key: string, more: object = {}): Promise<Answered> => {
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
const metadata = async (c: EntryComputer, sessionId: string, fields: object) => {
  tick();
  return c.agent("work_update_session_metadata", { sessionId, ...fields });
};
const setVoid = async (c: EntryComputer, sessionId: string, voided: boolean) => {
  tick();
  return c.agent("work_void_session", { sessionId, voided, reason: "Synthetic reason." });
};
const setConvention = async (c: EntryComputer, knowledgeId: string) => {
  tick();
  // Its reports settled first: one in doubt takes no mark.
  await c.person("PATCH", `/knowledge/${knowledgeId}`, { projectRoot: c.root, confirm: true });
  await c.person("PUT", `/knowledge/${knowledgeId}/convention`, { projectRoot: c.root, confirmed: true });
};
const convention = async (c: EntryComputer, key = "rule") => {
  tick();
  const { knowledge } = await c.agent("work_record_knowledge", {
    projectRoot: c.root,
    idempotencyKey: key,
    kind: "decision",
    title: `Rule ${key}`,
    body: `Synthetic rule ${key}.`,
  });
  await setConvention(c, knowledge.id);
  return knowledge.id as string;
};
const conventionsOf = async (c: EntryComputer) =>
  ((await c.agent("work_get_context", { projectRoot: c.root })).conventions?.items ?? []).map(({ id }: Answered) => id);
const toldOf = (receipt: Answered) =>
  (receipt.notes?.items ?? [])
    .filter(({ code }: Answered) => code.startsWith("convention_"))
    .map(({ code, knowledgeIds, more }: Answered) => [code, knowledgeIds, more]);

describe("a convention a write withdraws", () => {
  it.each<[string, (c: EntryComputer, rule: string) => Promise<Answered>]>([
    ["finalize", (c, rule) => finalize(c, "doubt", { contradictedKnowledgeIds: [rule] })],
    [
      "finalize that completes a start record",
      async (c, rule) => {
        await finalize(c, "doubt", { verification: { status: "in_progress" } });
        return finalize(c, "doubt", { contradictedKnowledgeIds: [rule] });
      },
    ],
    [
      "metadata",
      async (c, rule) => metadata(c, (await finalize(c, "doubt")).session.id, { contradictedKnowledgeIds: [rule] }),
    ],
    [
      "a later completion of a report that was settled",
      async (c, rule) => {
        const { session } = await finalize(c, "doubt", { contradictedKnowledgeIds: [rule] });
        await setConvention(c, rule);
        // A confirmation from before 1.8 does not name what it saw: it settles what is older than itself.
        const db = new DatabaseSync(c.store.databasePath);
        db.exec("UPDATE knowledge_feedback SET seen_json = NULL WHERE kind = 'manual_confirm'");
        db.close();
        expect(await conventionsOf(c)).toEqual([rule]);
        tick();
        return metadata(c, session.id, { completedAt: new Date(Date.now()).toISOString() });
      },
    ],
    [
      "restoring the Session that reports it",
      async (c, rule) => {
        const { session } = await finalize(c, "doubt", { contradictedKnowledgeIds: [rule] });
        await setVoid(c, session.id, true);
        await setConvention(c, rule);
        expect(await conventionsOf(c)).toEqual([rule]);
        return setVoid(c, session.id, false);
      },
    ],
  ])("is told by %s", async (_name, write) => {
    const c = await entryComputer();
    const rule = await convention(c);
    const receipt = await write(c, rule);
    expect(await conventionsOf(c)).toEqual([]);
    expect(toldOf(receipt)).toEqual([["convention_withdrawn", [rule], undefined]]);
  });

  it("is told to stay away by the write that takes the report back, by metadata and by voiding the Session", async () => {
    const c = await entryComputer();
    const rule = await convention(c);
    const { session } = await finalize(c, "doubt", { contradictedKnowledgeIds: [rule] });
    const voided = await setVoid(c, session.id, true);
    expect(toldOf(voided)).toEqual([["convention_stays_withdrawn", [rule], undefined]]);
    expect(toldOf(await setVoid(c, session.id, true))).toEqual([]);
    expect(toldOf(await setVoid(c, session.id, false))).toEqual([]);

    const corrected = await metadata(c, session.id, { appliedKnowledgeIds: [rule] });
    expect(corrected.knowledgeWarnings).toEqual({ applied_replaced_contradiction: [0] });
    expect(await conventionsOf(c)).toEqual([]);
    expect(toldOf(corrected)).toEqual([["convention_stays_withdrawn", [rule], undefined]]);
  });

  it("is not told where none was withdrawn, or the person took it away", async () => {
    const c = await entryComputer();
    const rule = await convention(c);
    const plain = await finalize(c, "use", { appliedKnowledgeIds: [rule] });
    expect(plain).not.toHaveProperty("notes");
    const { session } = await finalize(c, "doubt", { contradictedKnowledgeIds: [rule] });
    await setConvention(c, rule);
    await c.person("PUT", `/knowledge/${rule}/convention`, { projectRoot: c.root, confirmed: false });
    expect(await metadata(c, session.id, { appliedKnowledgeIds: [rule] })).not.toHaveProperty("notes");
  });

  it("is told again by a repeat of the finalize, until the person sets it again", async () => {
    const c = await entryComputer();
    const rule = await convention(c);
    const more = { contradictedKnowledgeIds: [rule] };
    const receipt = await finalize(c, "doubt", more);
    const again = await finalize(c, "doubt", more);
    expect(again.duplicate).toBe(true);
    expect(toldOf(again)).toEqual(toldOf(receipt));
    await setConvention(c, rule);
    expect(toldOf(await finalize(c, "doubt", more))).toEqual([]);
  });

  it("names three and counts the rest", async () => {
    const c = await entryComputer();
    const rules: string[] = [];
    for (const key of ["a", "b", "c", "d", "e"]) rules.push(await convention(c, key));
    const { session } = await finalize(c, "work");
    const receipt = await metadata(c, session.id, { contradictedKnowledgeIds: rules });
    expect(toldOf(receipt)).toEqual([["convention_withdrawn", rules.slice(0, 3), 2]]);
  });
});
