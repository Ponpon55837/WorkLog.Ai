import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { entryComputer, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

// The week of 24 to 30 December 2029 in Taipei, on both sides of both of its midnights.
const INSIDE = ["2029-12-23T16:00:00Z", "2029-12-26T04:00:00Z", "2029-12-30T15:59:59Z"];
const OUTSIDE = ["2029-12-23T15:59:59Z", "2029-12-30T16:00:00Z"];
const GAPS = ["Not checked on a phone."];

async function another(c: EntryComputer, name: string): Promise<{ id: string; root: string }> {
  const root = join(dirname(c.root), name);
  mkdirSync(root);
  const { id } = await c.person("POST", "/projects", { name, rootPath: root });
  await c.person("PATCH", `/projects/${id}`, { status: "tracked" });
  return { id, root };
}

/** What the partially verified number of a week leads to, page by page. */
async function followed(c: EntryComputer, projectId?: string) {
  const scope = `timeZone=Asia/Taipei${projectId ? `&projectId=${projectId}` : ""}`;
  const { totals, range } = await c.person("GET", `/reports?period=week&date=2029-12-26&${scope}`);
  const ids: string[] = [];
  let total = 0;
  for (let page = 1, more = true; more; page += 1) {
    const list = `/sessions?verification=partial&from=${range.from}&to=${range.to}&${scope}&page=${page}&pageSize=2`;
    const answer = await c.person("GET", list);
    ids.push(...answer.items.map((item: Answered) => item.id));
    total = answer.pageInfo.total;
    more = answer.pageInfo.hasNext;
  }
  return { counted: totals.passedWithGaps as number, total, ids: ids.sort() };
}

describe("the partially verified number of a week (#579)", () => {
  it("counts exactly the Sessions its list holds, over projects, pages, midnights, voids and pauses", async () => {
    const c = await entryComputer();
    const [second, paused] = [await another(c, "second"), await another(c, "paused")];
    const expected = { first: [] as string[], second: [] as string[] };
    const make = (key: string, projectRoot: string, completedAt: string, verification: object) =>
      c.finalize(key, { projectRoot, completedAt, verification });
    for (const [index, at] of INSIDE.entries()) {
      expected.first.push(await make(`first-${index}`, c.root, at, { status: "passed", gaps: GAPS }));
      expected.second.push(await make(`second-${index}`, second.root, at, { status: "passed", gaps: GAPS }));
      await make(`paused-${index}`, paused.root, at, { status: "passed", gaps: GAPS });
    }
    for (const [index, at] of OUTSIDE.entries())
      await make(`outside-${index}`, c.root, at, { status: "passed", gaps: GAPS });
    for (const [index, verification] of [
      { status: "passed", gaps: [] },
      { status: "passed" },
      { status: "failed", gaps: GAPS },
      { status: "not_run" },
      { status: "in_progress" },
    ].entries())
      await c.finalize(`other-${index}`, { completedAt: INSIDE[1], verification });
    const voided = await make("voided", c.root, INSIDE[1]!, { status: "passed", gaps: GAPS });
    await c.person("PATCH", `/sessions/${voided}/void`, { voided: true, reason: "Fixture." });
    await c.person("PATCH", `/projects/${paused.id}`, { status: "paused" });

    const answer = (ids: string[]) => ({ counted: ids.length, total: ids.length, ids: [...ids].sort() });
    expect(await followed(c)).toEqual(answer([...expected.first, ...expected.second]));
    expect(await followed(c, await c.projectId())).toEqual(answer(expected.first));
    expect(await followed(c, second.id)).toEqual(answer(expected.second));
    const cleared = await c.person("GET", "/sessions?from=2029-12-24&to=2029-12-30&timeZone=Asia/Taipei");
    expect(cleared.pageInfo.total).toBe(11);
  });
});
