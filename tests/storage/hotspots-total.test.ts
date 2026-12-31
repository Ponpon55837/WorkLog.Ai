// The hotspots list the first `limit` paths of a ranking; `total` is how many paths that ranking has.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { HotspotQuery } from "../../packages/core/src/index.js";
import { HotspotRepository } from "../../packages/storage/src/hotspot-repository.js";
import { buildProjections } from "../helpers/build-projections.js";
import { at, fixture } from "../helpers/repro-fixture.js";

const COMPLETE = { state: "complete" };
const cutAt = (limit: number) => ({
  state: "partial",
  reason: "scan_window",
  unresumable: { window: "insights.hotspots", examined: limit, limit },
});

/** `count` files of one project, ten per Session and day, each in a folder of its own; three more of another project. */
function world(count: number, where = {}) {
  const f = fixture(where);
  const [orchard, harbour] = [f.project("orchard"), f.project("harbour")];
  const files = Array.from({ length: count }, (_, index) => `src/part-${index}/file.ts`);
  for (let day = 0; day * 10 < count; day += 1) {
    f.finalize(orchard, `o-${day}`, { completedAt: at(day), files: files.slice(day * 10, day * 10 + 10) });
  }
  f.finalize(harbour, "h-0", { completedAt: at(0), files: ["docs/a.md", "docs/b.md", "lib/c.ts"] });
  buildProjections(f.store);
  const read = (query: HotspotQuery = {}) => {
    const answer = f.store.getHotspots({ timeZone: "UTC", projectId: orchard.id, ...query });
    if (answer.outcome !== "hotspots") throw new Error(answer.outcome);
    return { listed: answer.items.length, total: answer.total, completeness: answer.completeness };
  };
  return { ...f, orchard, harbour, read };
}

const EVERY_READ: ReadonlyArray<[string, HotspotQuery]> = [
  ["files, all time", {}],
  ["files, a period", { from: "2026-01-01" }],
  ["files, a search", { from: "2026-01-01", q: "file" }],
  ["folders, all time", { groupBy: "directory" }],
  ["folders, a period", { groupBy: "directory", from: "2026-01-01" }],
];

describe("the hotspots", () => {
  it.each([0, 19, 20, 21, 23, 45])("say how many of %i files, and of their folders, there are", (count) => {
    const { read } = world(count);
    const expected = { listed: Math.min(count, 20), total: count, completeness: count > 20 ? cutAt(20) : COMPLETE };
    for (const [name, query] of EVERY_READ) expect(read(query), name).toEqual(expected);
  });

  it("say how many there are past the most one answer lists", () => {
    const { read } = world(103);
    const expected = { listed: 100, total: 103, completeness: cutAt(100) };
    for (const [name, query] of EVERY_READ) expect(read({ ...query, limit: 100 }), name).toEqual(expected);
  });

  it("count one project or every tracked one, whatever the limit", () => {
    const { store, orchard, read } = world(23);
    const others = (query: HotspotQuery) => (query.q ? 0 : query.groupBy ? 2 : 3);
    for (const [name, query] of EVERY_READ) {
      for (const limit of [1, 5, 100]) expect(read({ ...query, limit }).total, name).toBe(23);
      expect(read({ ...query, projectId: undefined }).total, name).toBe(23 + others(query));
    }
    store.updateProject(orchard.id, { status: "paused" });
    for (const [name, query] of EVERY_READ) {
      for (const limit of [1, 20]) {
        expect(read({ ...query, limit, projectId: undefined }).total, name).toBe(others(query));
      }
    }
  });
});

describe("the total of the hotspots", () => {
  it("is of the period and the search that are asked for", () => {
    const { read } = world(45);
    expect(read({ from: "2026-01-02", to: "2026-01-03" })).toEqual({ listed: 20, total: 20, completeness: COMPLETE });
    expect(read({ from: "2026-01-02", to: "2026-01-03", limit: 5 })).toEqual({
      listed: 5,
      total: 20,
      completeness: cutAt(5),
    });
    expect(read({ from: "2026-01-01", q: "part-1", limit: 5 }).total).toBe(11);
    expect(read({ from: "2026-01-01", q: "part-1", limit: 5, groupBy: "directory" }).total).toBe(11);
    expect(read({ from: "2026-01-01", q: "nowhere" })).toEqual({ listed: 0, total: 0, completeness: COMPLETE });
  });

  it("is missing while the path index cannot be read, and stands beside a pending one", () => {
    const { db, read, finalize, orchard } = world(23);
    const catchUp = vi.spyOn(HotspotRepository.prototype, "catchUp").mockImplementation(() => undefined);
    finalize(orchard, "late", { completedAt: at(9), files: ["src/late.ts"] });
    expect(read()).toMatchObject({
      listed: 20,
      total: 23,
      completeness: { state: "pending", reason: "behind", unresumable: { window: "insights.hotspots" } },
    });
    db.exec("UPDATE projection_state SET version = version + 1 WHERE name = 'session_paths'");
    for (const [, query] of EVERY_READ) {
      expect(read(query)).toMatchObject({ listed: 0, total: undefined, completeness: { reason: "newer_version" } });
    }
    catchUp.mockRestore();
  });

  it("is of the snapshot that is listed, whatever is written between the two reads", () => {
    const { db, orchard, read } = world(23, { onDisk: true });
    const other = new DatabaseSync(db.location()!);
    const prepare = db.prepare.bind(db);
    let removed = 0;
    const spy = vi.spyOn(db, "prepare").mockImplementation((sql) => {
      if (/COUNT\(\*\) AS total\s.*path_stats/s.test(sql) && removed === 0) {
        const gone = "project = (SELECT walk_seq FROM projects WHERE id = ?) AND path_key = 'src/part-0/file.ts'";
        removed = Number(other.prepare(`DELETE FROM path_stats WHERE ${gone}`).run(orchard.id).changes);
      }
      return prepare(sql);
    });
    const { total } = read();
    spy.mockRestore();
    other.close();
    expect([removed, total, read().total]).toEqual([1, 23, 22]);
  });

  it("is not counted for the risks of a report, whose completeness the ranking's cut leaves alone", () => {
    const { store, orchard } = world(45);
    const hotspots = vi.spyOn(HotspotRepository.prototype, "hotspots");
    const report = store.getReport({
      language: "zh-TW",
      period: "day",
      from: "2026-01-01",
      to: "2026-01-31",
      timeZone: "UTC",
      projectId: orchard.id,
    });
    if (report.outcome !== "report") throw new Error(report.outcome);
    expect(hotspots).toHaveBeenCalledOnce();
    expect(hotspots.mock.results[0]!.value).not.toHaveProperty("total");
    expect(report.completeness).toEqual(COMPLETE);
    hotspots.mockRestore();
  });
});
