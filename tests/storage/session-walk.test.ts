import { describe, expect, it } from "vitest";
import { at, fixture } from "../helpers/repro-fixture.js";

function walk(
  f: ReturnType<typeof fixture>,
  options: Record<string, unknown>,
  limit: number,
  between?: (page: number) => void,
) {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 1; page < 200; page += 1) {
    const result = f.store.walkSessionIds(options, { cursor, limit });
    if (result.outcome !== "session_ids") throw new Error("Unexpected refusal.");
    ids.push(...result.sessionIds);
    between?.(page);
    if (result.completeness.state === "complete") break;
    cursor = (result.completeness as { nextCursor: string }).nextCursor;
  }
  return ids;
}

describe("session walk", () => {
  it("reaches every Session once while completed_at and updated_at are rewritten between pages", () => {
    const f = fixture();
    const owner = f.project("walk");
    const all = Array.from({ length: 23 }, (_, index) =>
      f.finalize(owner, `w-${index}`, { completedAt: at(1, index), files: ["src/a.ts"] }),
    );
    const bump = f.db.prepare("UPDATE sessions SET completed_at = ?, updated_at = ? WHERE id = ?");
    const ids = walk(f, { projectId: owner.id }, 5, (page) => {
      // Each page, a Session from the far end of the walk completes in place and jumps to the top of the display order.
      bump.run(at(30 + page), at(30 + page), all[page - 1]!);
      bump.run(at(40 + page), at(40 + page), all[22 - page]!);
    });
    expect(ids).toHaveLength(23);
    expect(new Set(ids)).toEqual(new Set(all));
  });

  it("skips voided Sessions and refuses a cursor made for another filter", () => {
    const f = fixture();
    const first = f.project("one");
    const second = f.project("two");
    for (let index = 0; index < 4; index += 1)
      f.finalize(first, `a-${index}`, { completedAt: at(1, index), files: [] });
    const voided = f.finalize(first, "a-void", { completedAt: at(2), files: [] });
    f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at(3), voided);
    f.finalize(second, "b-0", { completedAt: at(1), files: [] });
    expect(walk(f, { projectId: first.id }, 2)).toHaveLength(4);
    const page = f.store.walkSessionIds({ projectId: first.id }, { limit: 2 });
    const cursor = (page as { completeness: { nextCursor: string } }).completeness.nextCursor;
    expect(f.store.walkSessionIds({ projectId: second.id }, { cursor })).toMatchObject({
      outcome: "invalid_cursor",
      reason: "other_query",
    });
  });
});
