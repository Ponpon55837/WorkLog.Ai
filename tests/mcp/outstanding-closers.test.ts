// A page of closed items names their closers in its one dictionary of Sessions, within the answer's size (#745).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOutstandingItems } from "../../apps/mcp/src/outstanding-list.js";
import { AGENT_ANSWER_CHARACTERS, serializedLength } from "../../packages/core/src/index.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2031, 0, 1) }));
afterEach(() => void vi.useRealTimers());

type Status = "pending" | "completed" | "not_needed";
type Page = Extract<ReturnType<typeof listOutstandingItems>, { outcome: "outstanding_items" }>;

function walk(f: Fixture, args: { projectRoot?: string; status: Status }): Page[] {
  const pages: Page[] = [];
  let cursor: string | undefined;
  do {
    const page = listOutstandingItems(f.store, { limit: 100, ...args, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "outstanding_items") throw new Error(page.outcome);
    expect(serializedLength(page)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    pages.push(page);
    cursor = page.completeness && "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
  } while (cursor);
  return pages;
}

/** `count` Sessions that each left one step, and as many that each closed one of them, all titled `title(key)`. */
function closedEach(f: Fixture, count: number, title = (key: string) => key) {
  const owner = f.project("closers");
  const work = (key: string, day: number, nextSteps: string[]) => {
    const id = f.finalize(owner, key, { completedAt: at(day), files: [], nextSteps });
    f.db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(title(key), id);
    return id;
  };
  const sources = Array.from({ length: count }, (_, n) => work(`source-${n}`, 1, [`Step ${n} `.padEnd(150, "x")]));
  const closers = sources.map((source, n) => {
    const closer = work(`closer-${n}`, 2, []);
    const id = String(f.db.prepare("SELECT id FROM outstanding_items WHERE source_session_id = ?").get(source)!.id);
    f.store.resolveOutstandingItems({ sessionId: closer, resolvedOutstandingItemIds: [id] });
    return closer;
  });
  return { ...owner, sources, closers };
}

describe("work_list_outstanding_items: the closers of a page's items", () => {
  it.each([true, false])("lists each closed item once, with its closer's entry (project at top: %s)", (top) => {
    const f = fixture();
    const owner = closedEach(f, 90);
    const pages = walk(f, { status: "completed", ...(top ? { projectRoot: owner.root } : {}) });
    expect(pages[0]!.total).toBe(90);
    const items = pages.flatMap((page) => page.items);
    expect(items.map(({ sourceSessionId }) => sourceSessionId)).toEqual(owner.sources);
    expect(items.map(({ closedBySessionId }) => closedBySessionId)).toEqual(owner.closers);
    for (const page of pages) {
      const named = page.items.flatMap((item) => [item.sourceSessionId, item.closedBySessionId!]);
      expect(Object.keys(page.sessions).sort()).toEqual([...new Set(named)].sort());
      for (const { sourceSessionId, closedBySessionId } of page.items) {
        expect(page.sessions[sourceSessionId]).not.toHaveProperty("verification");
        expect(page.sessions[closedBySessionId!]).toEqual({
          title: `closer-${owner.closers.indexOf(closedBySessionId!)}`,
          completedAt: at(2),
          verification: "passed",
        });
      }
    }
    // The longest prefix: the next page's first item and its two entries would not have fitted.
    for (const [index, page] of pages.slice(0, -1).entries()) {
      const next = pages[index + 1]!;
      const [item] = next.items;
      const added = [item, next.sessions[item!.sourceSessionId], next.sessions[item!.closedBySessionId!]];
      expect(serializedLength(page) + serializedLength(added) + 90).toBeGreaterThan(AGENT_ANSWER_CHARACTERS - 200);
    }
  });

  it("fits the first row of a page however wide the titles of its two Sessions are", () => {
    const f = fixture();
    const owner = closedEach(f, 3, (key) => `${key} `.padEnd(60_000, "w"));
    const pages = walk(f, { status: "completed", projectRoot: owner.root });
    expect(pages.map((page) => page.items.length)).toEqual([1, 1, 1]);
    expect(pages.flatMap(({ items }) => items.map(({ closedBySessionId }) => closedBySessionId))).toEqual(
      owner.closers,
    );
    for (const { sessions } of pages)
      for (const { title } of Object.values(sessions)) expect(title.length).toBeGreaterThan(9_000);
  });

  it("says a Session once that is one item's source and another's closer, whichever comes first", () => {
    const f = fixture();
    const owner = f.project("both");
    const first = f.finalize(owner, "first", { completedAt: at(1), files: [], nextSteps: ["One."] });
    const both = f.finalize(owner, "both", { completedAt: at(2), files: [], nextSteps: ["Two.", "Three."] });
    const idOf = (text: string) =>
      String(f.db.prepare("SELECT id FROM outstanding_items WHERE text = ?").get(text)!.id);
    f.store.resolveOutstandingItems({ sessionId: both, resolvedOutstandingItemIds: [idOf("One."), idOf("Two.")] });
    f.store.updateOutstandingItemStatus(idOf("Three."), "completed", "web");
    const [page] = walk(f, { status: "completed", projectRoot: owner.root });
    expect(page!.items.map(({ closedBy, closedBySessionId }) => [closedBy, closedBySessionId])).toEqual([
      ["later_session", both],
      ["self_reported", both],
      ["user", undefined],
    ]);
    const told = { completedAt: expect.any(String), checkout: "unknown" };
    expect(page!.sessions).toEqual({
      [first]: { title: "Session first", ...told },
      [both]: { title: "Session both", ...told, verification: "passed" },
    });
  });

  it("names no closer on a pending page, though the item was closed before", () => {
    const f = fixture();
    const owner = closedEach(f, 1);
    const id = String(f.db.prepare("SELECT id FROM outstanding_items").get()!.id);
    vi.setSystemTime(Date.now() + 60_000);
    f.store.updateOutstandingItemStatus(id, "pending", "web");
    const [page] = walk(f, { status: "pending", projectRoot: owner.root });
    expect(Object.keys(page!.items[0]!).filter((key) => key.startsWith("clos"))).toEqual([]);
    expect(page!.sessions).toEqual({
      [owner.sources[0]!]: { title: "source-0", completedAt: at(1), checkout: "unknown" },
    });
  });
});
