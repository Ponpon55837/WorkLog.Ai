// The versions of the Agent reports, by cursor: how many there are in all, and a page that goes on where the last ended.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { ReportSummaryQuery } from "../../packages/core/src/index.js";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";

/** `count` versions of one project's day, three of every instant; two of another day; three of another project. */
function world(count: number, where = {}) {
  const f = fixture(where);
  const publish = (name: string) => {
    const { id: projectId } = f.project(name);
    const created = f.store.createReportSynthesisRequest({
      period: "day",
      date: "2026-01-02",
      timeZone: "UTC",
      projectId,
    });
    if (created.outcome !== "report_synthesis_request") throw new Error(created.outcome);
    const saved = f.store.saveReportSummary({
      requestId: created.request.id,
      title: "Version",
      executiveSummary: "A fictional period.",
      highlights: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [],
      generatedByAgent: "claude",
      promptVersion: "report-synthesis-v2",
    });
    if (saved.outcome !== "report_summary_saved") throw new Error(saved.outcome);
    const template = f.db.prepare("SELECT * FROM report_summaries WHERE id = ?").get(saved.summary.id)!;
    f.db.prepare("DELETE FROM report_summaries WHERE id = ?").run(saved.summary.id);
    return { projectId, add: copyRows(f.db, "report_summaries", template) };
  };
  const [orchard, harbour] = [publish("orchard"), publish("harbour")];
  const versions = Array.from({ length: count }, (_, index) => ({
    id: `v-${String((index * 7) % 1000).padStart(4, "0")}`,
    created_at: at(Math.floor(index / 3)),
  }));
  for (const version of versions) orchard.add(version);
  for (let index = 0; index < 2; index += 1)
    orchard.add({
      id: `other-day-${index}`,
      created_at: at(100 + index),
      range_from: "2026-01-05",
      range_to: "2026-01-05",
    });
  for (let index = 0; index < 3; index += 1) harbour.add({ id: `harbour-${index}`, created_at: at(200 + index) });

  const scope = { period: "day", date: "2026-01-02", projectId: orchard.projectId, currentOnly: false } as const;
  const list = (options: ReportSummaryQuery = scope) => {
    const page = f.store.listReportSummaries(options);
    if (page.outcome !== "report_summaries") throw new Error(page.outcome);
    return page;
  };
  /** Every page to the end: the ids, the size of each page and the totals they gave. */
  const readOn = (options: ReportSummaryQuery = scope) => {
    const [ids, sizes, totals]: [string[], number[], Array<number | undefined>] = [[], [], []];
    let cursor: string | undefined;
    do {
      const page = list({ ...options, cursor });
      ids.push(...page.summaries.map(({ id }) => id));
      sizes.push(page.summaries.length);
      totals.push(page.total);
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    } while (cursor);
    return { ids, sizes, totals };
  };
  const expected = [...versions]
    .sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1))
    .map(({ id }) => id);
  return { ...f, scope, list, readOn, expected };
}

describe("the versions of a report", () => {
  it.each([
    [0, [0]],
    [19, [19]],
    [20, [20]],
    [21, [20, 1]],
    [23, [20, 3]],
    [45, [20, 20, 5]],
  ])("of %i lists every one once in pages of %j, and says how many on the first", (count, sizes) => {
    const { readOn, expected } = world(count);
    const read = readOn();
    expect(read.sizes).toEqual(sizes);
    expect(read.ids).toEqual(expected);
    expect(read.totals).toEqual([count, ...sizes.slice(1).map(() => undefined)]);
  });

  it("goes on inside one instant, whatever the page's size", () => {
    const { readOn, scope, expected } = world(11);
    for (const limit of [1, 2, 4]) expect(readOn({ ...scope, limit }).ids).toEqual(expected);
  });

  it("counts within the period, the project and the scope that are asked for", () => {
    const { list, scope } = world(21);
    expect(list().total).toBe(21);
    expect(list({ projectId: scope.projectId, currentOnly: false }).total).toBe(23);
    expect(list({ currentOnly: false }).total).toBe(26);
    expect(list({ currentOnly: false, scopeType: "all" }).total).toBe(0);
    expect(list({ ...scope, date: "2026-01-05" }).total).toBe(2);
  });

  it("goes through the current versions by cursor too, without a total", () => {
    const { readOn, list } = world(21);
    const read = readOn({ limit: 1 });
    expect(read.ids).toEqual(list({}).summaries.map(({ id }) => id));
    expect(read.ids).toHaveLength(3);
    expect(read.totals).toEqual([undefined, undefined, undefined]);
    expect(list({}).completeness).toEqual({ state: "complete" });
  });

  it("refuses the cursor of another list", () => {
    const { store, list, scope } = world(21);
    const { completeness } = list();
    const cursor = "nextCursor" in completeness ? completeness.nextCursor : undefined;
    expect(cursor).toBeDefined();
    for (const other of [
      { ...scope, currentOnly: true },
      { ...scope, projectId: undefined },
      { ...scope, date: "2026-01-05" },
    ])
      expect(store.listReportSummaries({ ...other, cursor })).toEqual({
        outcome: "invalid_cursor",
        reason: "other_query",
      });
  });

  it("lists and counts from one snapshot, whatever is written between the two reads", () => {
    const { db, list } = world(23, { onDisk: true });
    const other = new DatabaseSync(db.location()!);
    const prepare = db.prepare.bind(db);
    let removed = 0;
    const spy = vi.spyOn(db, "prepare").mockImplementation((sql) => {
      if (/SELECT COUNT\(\*\) AS total.*report_summaries/s.test(sql) && removed === 0)
        removed = Number(other.prepare("DELETE FROM report_summaries WHERE id = 'v-0000'").run().changes);
      return prepare(sql);
    });
    const { total } = list();
    spy.mockRestore();
    other.close();
    expect([removed, total, list().total]).toEqual([1, 23, 22]);
  });
});
