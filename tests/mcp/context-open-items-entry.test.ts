import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import {
  carry,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";

let c: EntryComputer;

beforeEach(async () => {
  c = await entryComputer();
  buildProjections(c.store);
});

/** A Session with `count` next steps, each named after it. */
const work = (key: string, count: number, more: object = {}, at = c): Promise<string> => {
  tick();
  const nextSteps = Array.from({ length: count }, (_, index) => `[${key}.${index}] Recheck the gauge.`);
  return at.finalize(key, { ...workSummary({ nextSteps }), ...more });
};
const tagOf = (item: string | { text: string }): string =>
  /^\[(.+?)\]/.exec(typeof item === "string" ? item : item.text)![1]!;

/** What the start of a task shows: the items under the Sessions, the column of the older ones, and how many are open. */
async function opened(at = c) {
  const context = await at.agent("work_get_context", { projectRoot: at.root });
  const under = context.recentSessions.flatMap((session: Answered) => (session.openItems ?? []).map(tagOf));
  return {
    under: under as string[],
    column: context.pendingOutstandingItems.map(tagOf) as string[],
    total: context.pendingOutstandingItemsTotal as number,
  };
}
const idOf = async (tag: string): Promise<string> => {
  const { items } = await c.person("GET", "/outstanding-items?pageSize=100&status=pending");
  return items.find((item: { text: string }) => tagOf(item) === tag).id;
};

describe("the open items at the start of a task (#737)", () => {
  it("shows older ones in the column, none twice, after weeks in which nobody closes any", async () => {
    await work("kept", 2);
    for (let index = 0; index < 12; index += 1) await work(`day-${index}`, index % 3 === 0 ? 1 : 0);
    const { under, column, total } = await opened();
    expect(under).not.toContain("kept.0");
    expect(column).toEqual(["kept.0", "kept.1"]);
    expect(column.filter((tag) => under.includes(tag))).toEqual([]);
    expect(total).toBe(under.length + column.length);
  });

  it("does not bring back what an Agent or a person closed, nor what a void or a pause took out", async () => {
    const old = await work("old", 4);
    for (let index = 0; index < 12; index += 1) await work(`day-${index}`, 0);
    expect((await opened()).column).toEqual(["old.0", "old.1", "old.2", "old.3"]);
    await work("closer", 0, { resolvedOutstandingItemIds: [await idOf("old.0")] });
    await c.person("PATCH", `/outstanding-items/${await idOf("old.1")}`, { status: "not_needed" });
    expect(await opened()).toMatchObject({ column: ["old.2", "old.3"], total: 2 });

    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    buildProjections(other.store);
    expect(await opened(other)).toEqual(await opened());

    for (const [voided, column] of [
      [true, []],
      [false, ["old.2", "old.3"]],
    ] as const) {
      tick();
      await c.person("PATCH", `/sessions/${old}/void`, { voided, reason: "Fixture." });
      expect(await opened()).toMatchObject({ column, total: column.length });
      await carry(c, other);
      expect(await opened(other)).toEqual(await opened());
    }
    await c.person("PATCH", `/projects/${await c.projectId()}`, { status: "paused" });
    expect((await c.agent("work_get_context", {})).pendingOutstandingItemsTotal).toBe(0);
    await c.person("PATCH", `/projects/${await c.projectId()}`, { status: "tracked" });
    expect(await opened()).toMatchObject({ column: ["old.2", "old.3"], total: 2 });
  });
});
