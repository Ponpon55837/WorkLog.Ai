import { describe, expect, it } from "vitest";
import { carry, entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const OPEN = { verification: { status: "in_progress" } };

const linksOf = async (c: EntryComputer, sessionId: string) =>
  ((await c.person("GET", `/sessions/${sessionId}/links`)).items as Answered[]).map((link) => [
    link.sessionId,
    link.relation,
  ]);
const exported = async (c: EntryComputer) => (await c.file()).tables.session_links as Answered[];
const link = (c: EntryComputer, from: string, to: string, relation: string) => {
  tick();
  return c.person("POST", `/sessions/${from}/links`, { relatedSessionId: to, relation });
};

/** The finished Session A, and C that has started and not finished. */
async function setup() {
  const c = await entryComputer();
  const a = await c.finalize("a");
  tick();
  const later = await c.finalize("c", OPEN);
  const finish = () => c.finalize("c", { parentSessionId: a });
  return { c, a, later, finish };
}

describe("a pair of Sessions linked by a person and named again when the later one finishes", () => {
  it.each(["the later Session", "the earlier Session"])("keeps its one link, made from %s", async (from) => {
    const { c, a, later, finish } = await setup();
    if (from === "the later Session") await link(c, later, a, "related");
    else await link(c, a, later, "related");
    const [stored] = await exported(c);
    tick();
    expect(await finish()).toBe(later);
    expect(await exported(c)).toMatchObject([{ id: stored!.id, created_at: stored!.created_at }]);
    expect(await linksOf(c, later)).toEqual([[a, expect.any(String)]]);
    expect(await linksOf(c, a)).toEqual([[later, expect.any(String)]]);
    const before = await exported(c);
    tick();
    await finish();
    expect(await exported(c)).toEqual(before);
  });

  it("continues the earlier Session, from both ends, when nobody linked them before", async () => {
    const { c, a, later, finish } = await setup();
    await finish();
    expect(await linksOf(c, later)).toEqual([[a, "continues"]]);
    expect(await linksOf(c, a)).toEqual([[later, "continued_by"]]);
    expect(await exported(c)).toHaveLength(1);
  });

  it("can be turned around, made plain again and removed, and no other link changes", async () => {
    const { c, a, later, finish } = await setup();
    const third = await c.finalize("third", { parentSessionId: a });
    await finish();
    await link(c, a, later, "continues");
    expect(await linksOf(c, later)).toEqual([[a, "continued_by"]]);
    await link(c, later, a, "related");
    expect(await linksOf(c, later)).toEqual([[a, "related"]]);
    expect(await exported(c)).toHaveLength(2);
    tick();
    await c.person("DELETE", `/sessions/${a}/links/${later}`);
    expect(await linksOf(c, later)).toEqual([]);
    expect(await linksOf(c, third)).toEqual([[a, "continues"]]);
  });

  it("has one link after both computers linked the pair, each from another end", async () => {
    const { c, a, later } = await setup();
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    await link(c, a, later, "related");
    // Here `c` is another computer's key: the record is finished by the key a repeat of `c` is offered.
    await other.finalize(`record:${later}`, { parentSessionId: a });
    await carry(other, c);
    await carry(c, other);
    for (const computer of [c, other]) {
      expect(await exported(computer)).toHaveLength(1);
      expect(await linksOf(computer, later)).toEqual([[a, "related"]]);
    }
  });
});
