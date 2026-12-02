import { describe, expect, it } from "vitest";
import { at, fixture } from "../helpers/repro-fixture.js";

type Fixture = ReturnType<typeof fixture>;

function seed(f: Fixture, name: string, count: number, tiedEvery = 0) {
  const owner = f.project(name);
  const ids = Array.from({ length: count }, (_, index) =>
    f.finalize(owner, `${name}-${index}`, {
      // Every `tiedEvery`-th Session shares its completion time with the one before, so the id has to break the tie.
      completedAt: at(1, tiedEvery && index % tiedEvery === 1 ? index - 1 : index),
      files: ["src/a.ts"],
    }),
  );
  return { owner, ids };
}

function pages(f: Fixture, options: Record<string, unknown>, limit: number, between?: (page: number) => void) {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 1; page < 400; page += 1) {
    const result = f.store.listSessionsByCursor(options, { cursor, limit });
    if (result.outcome !== "sessions") throw new Error(`Unexpected ${result.outcome}.`);
    ids.push(...result.items.map((item) => item.id));
    between?.(page);
    if (result.completeness.state === "complete") break;
    cursor = (result.completeness as { nextCursor: string }).nextCursor;
  }
  return ids;
}

function pageNumberOrder(f: Fixture, options: Record<string, unknown>) {
  const ids: string[] = [];
  for (let page = 1; ; page += 1) {
    const result = f.store.listSessionsPage({ ...options, page, pageSize: 7 });
    ids.push(...result.items.map((item) => item.id));
    if (!result.pageInfo.hasNext) return ids;
  }
}

describe("sessions list by cursor", () => {
  it("walks the same rows in the same order as the page numbers, ties included", () => {
    const f = fixture();
    const { owner } = seed(f, "tie", 31, 3);
    const options = { projectId: owner.id, trackedOnly: true };
    expect(pages(f, options, 4)).toEqual(pageNumberOrder(f, options));
    expect(pages(f, options, 100)).toEqual(pageNumberOrder(f, options));
  });

  it("covers all projects and the date, agent and voided filters like the page read", () => {
    const f = fixture();
    seed(f, "one", 9);
    const { ids } = seed(f, "two", 9);
    f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at(50), ids[0]!);
    for (const options of [
      { trackedOnly: true },
      { trackedOnly: true, voided: "only" },
      { trackedOnly: true, voided: "include" },
      { trackedOnly: true, from: "2026-01-02", to: "2026-01-02" },
    ])
      expect(pages(f, options, 5)).toEqual(pageNumberOrder(f, options));
  });

  it("loses no untouched Session when others are added or completed between pages", () => {
    const f = fixture();
    const { owner, ids } = seed(f, "live", 20);
    const bump = f.db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?");
    const walked = pages(f, { projectId: owner.id, trackedOnly: true }, 5, (page) => {
      bump.run(at(100 + page), ids[page]!);
      f.finalize(owner, `late-${page}`, { completedAt: at(200 + page), files: [] });
    });
    // Rows that moved or arrived above the cursor are not repeated; every row nobody touched is read exactly once.
    expect(new Set(walked).size).toBe(walked.length);
    const touched = new Set([1, 2, 3, 4].map((page) => ids[page]!));
    for (const id of ids.filter((id) => !touched.has(id))) expect(walked.filter((seen) => seen === id)).toHaveLength(1);
  });

  it("refuses a cursor made for another filter and one that is not a cursor", () => {
    const f = fixture();
    const { owner } = seed(f, "cur", 12);
    const first = f.store.listSessionsByCursor({ projectId: owner.id, trackedOnly: true }, { limit: 5 });
    if (first.outcome !== "sessions" || first.completeness.state !== "partial") throw new Error("Expected a cursor.");
    const cursor = (first.completeness as { nextCursor: string }).nextCursor;
    expect(
      f.store.listSessionsByCursor({ projectId: owner.id, trackedOnly: true, voided: "only" }, { cursor }).outcome,
    ).toBe("invalid_cursor");
    expect(
      f.store.listSessionsByCursor({ projectId: owner.id, trackedOnly: true }, { cursor: "garbage" }).outcome,
    ).toBe("invalid_cursor");
    expect(f.store.listSessionsByCursor({ projectId: owner.id, trackedOnly: true }, { cursor }).outcome).toBe(
      "sessions",
    );
  });

  it("pages a text query with the same matches as the page read", () => {
    const f = fixture();
    const { owner } = seed(f, "text", 14);
    const options = { projectId: owner.id, trackedOnly: true, query: "text-1" };
    const byCursor = pages(f, options, 3);
    expect(byCursor.length).toBeGreaterThan(1);
    expect(byCursor).toEqual(pageNumberOrder(f, options));
  });

  it("serves Agents by cursor with the scope rules of the page read", () => {
    const f = fixture();
    const { owner } = seed(f, "agent", 6);
    const first = f.store.listSessionsForAgentByCursor({ projectId: owner.id, limit: 4 });
    expect(first).toMatchObject({ outcome: "sessions", completeness: { state: "partial" } });
    const skipped = f.store.listSessionsForAgentByCursor({ projectRoot: "/definitely/not/tracked", limit: 4 });
    expect(skipped.outcome).toBe("skipped");
  });
});
