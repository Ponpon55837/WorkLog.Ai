// Finding outstanding items by words (#747): one condition for the Agent's walk, the web's select-all and its list.
import { describe, expect, it } from "vitest";
import type { OutstandingItemWalkResult } from "../../packages/core/src/index.js";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";

type Walked = Extract<OutstandingItemWalkResult, { outcome: "outstanding_items" }>;

/** One project whose items, in arrival order, are `texts`, of its two Sessions in turn, which have `titles`. */
function world(texts: readonly string[], titles: readonly [string, string] = ["First", "Second"]) {
  const f = fixture();
  const owner = f.project("orchard");
  const sessions = [1, 2].map((day) =>
    f.finalize(owner, `s-${day}`, {
      completedAt: at(day),
      files: ["src/a.ts"],
      nextSteps: day === 1 ? ["template"] : [],
    }),
  );
  sessions.forEach((sessionId, index) => f.store.updateSessionTitle({ sessionId, title: titles[index]! }));
  const template = f.db.prepare("SELECT * FROM outstanding_items").get() as Record<string, unknown>;
  f.db.exec("DELETE FROM outstanding_items");
  const add = copyRows(f.db, "outstanding_items", template);
  f.db.exec("BEGIN");
  texts.forEach((text, index) => {
    const id = `item-${String(index).padStart(5, "0")}`;
    add({ id, source_session_id: sessions[index % 2], position: index, text, status: "pending" });
  });
  f.db.exec("COMMIT");
  const page = (input: Record<string, unknown>): Walked => {
    const result = f.store.walkOutstandingItems({ projectId: owner.id, ...input });
    if (result.outcome !== "outstanding_items") throw new Error(result.outcome);
    return result;
  };
  const cursorOf = ({ completeness }: Pick<Walked, "completeness">) =>
    completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
  /** What each entry answers to the same words: the Agent's walk, the web's select-all and the web's list. */
  const found = (q: string, limit = 7) => {
    const agent: string[] = [];
    let cursor: string | undefined;
    let total: number | undefined;
    do {
      const read = page({ q, limit, ...(cursor ? { cursor } : {}) });
      if (!cursor) total = read.total;
      agent.push(...read.items.map((item) => item.id));
      cursor = cursorOf(read);
    } while (cursor);
    const ids = f.store.listOutstandingItemIds({ projectId: owner.id, q });
    const list = f.store.listOutstandingItems({ projectId: owner.id, q, pageSize: 100 });
    if (ids.outcome !== "outstanding_item_ids" || list.outcome !== "outstanding_items") throw new Error("refused");
    return { agent, total, web: ids.itemIds, list: list.items.map((item) => item.id), listTotal: list.pageInfo.total };
  };
  return { ...f, owner, sessions, page, cursorOf, found };
}

const TEXTS = [
  "重新整理匯出畫面的說明文字",
  "Rename the Orchard export button",
  "Check packages/storage/src/rows.ts for a missing index",
  "Follow up on #747 after the release",
  "Follow up on #7470, another issue",
  "Rename the 50%_off label",
];

describe("outstanding items found by their words", () => {
  it.each([
    ["Chinese", "匯出畫面", [0]],
    ["English, in any case", "orchard EXPORT", [1]],
    ["words in any order", "button rename", [1]],
    ["a path", "packages/storage/src/rows.ts", [2]],
    ["an issue number", "#747", [3, 4]],
    ["a quoted phrase", '"#747 after"', [3]],
    ["characters LIKE would expand", "%_", [5]],
    ["several of them, oldest first", "rename", [1, 5]],
    ["none", "absent", []],
    ["blank text, which filters nothing", "  ", [0, 1, 2, 3, 4, 5]],
  ])("by %s: the same items, count and order for the Agent and the web", (_name, q, expected) => {
    const ids = expected.map((index) => `item-0000${index}`);
    const { agent, total, web, list, listTotal } = world(TEXTS).found(q, 1);
    expect({ agent, total, web, listTotal }).toEqual({
      agent: ids,
      total: ids.length,
      web: ids,
      listTotal: ids.length,
    });
    expect([...list].sort()).toEqual(ids);
  });

  it("finds the one match behind 2,000 others in the first answer, with its total", () => {
    const { page, found } = world(Array.from({ length: 2_001 }, (_, index) => (index === 2_000 ? "needle" : "straw")));
    expect(page({ q: "needle", limit: 5 })).toMatchObject({
      items: [{ id: "item-02000" }],
      total: 1,
      completeness: { state: "complete" },
    });
    expect(found("needle")).toMatchObject({ agent: ["item-02000"], total: 1, web: ["item-02000"], listTotal: 1 });
  });

  it.each([
    ["the title alone", "匯出 PANEL", ["item-00000", "item-00002"]],
    ["the title and the text, a word in each", "panel button", ["item-00000"]],
    ["the text of one and the title of another", "label", ["item-00001", "item-00002", "item-00003"]],
    ["no word across the two", '"panel rename"', []],
    ["a word that neither has", "panel absent", []],
  ])("by %s", (_name, q, ids) => {
    const { found } = world(
      ["Rename the button", "Check the index", "Move the label", "Draw the frame"],
      ["匯出 panel", "Label printer"],
    );
    const { agent, total, web, list, listTotal } = found(q, 1);
    expect({ agent, total, web, listTotal }).toEqual({
      agent: ids,
      total: ids.length,
      web: ids,
      listTotal: ids.length,
    });
    expect([...list].sort()).toEqual(ids);
  });

  it("leaves out the items of a voided Session whose title matches", () => {
    const { store, sessions, found } = world(["one", "two"], ["Orchard panel", "Harbor panel"]);
    store.setSessionVoid({ sessionId: sessions[0]!, voided: true, reason: "Recorded twice." });
    expect(found("panel")).toMatchObject({ agent: ["item-00001"], total: 1, web: ["item-00001"], listTotal: 1 });
  });

  it("finds the one item of a Session by its title behind 2,000 of another", () => {
    const { db, sessions, page, found } = world(
      Array.from({ length: 2_001 }, () => "straw"),
      ["Plain", "Needle case"],
    );
    db.prepare(
      "UPDATE outstanding_items SET source_session_id = ?, position = position + 5000 WHERE id < 'item-02000'",
    ).run(sessions[0]!);
    db.prepare("UPDATE outstanding_items SET source_session_id = ? WHERE id = 'item-02000'").run(sessions[1]!);
    expect(page({ q: "needle", limit: 5 })).toMatchObject({ items: [{ id: "item-02000" }], total: 1 });
    expect(found("needle straw")).toMatchObject({ agent: ["item-02000"], total: 1, web: ["item-02000"], listTotal: 1 });
  });

  it("counts the matches of every page on the first page alone", () => {
    const { page, cursorOf, found } = world(Array.from({ length: 60 }, (_, index) => (index % 3 ? "straw" : "needle")));
    const first = page({ q: "needle", limit: 8 });
    expect(first).toMatchObject({ total: 20 });
    expect(first.items).toHaveLength(8);
    expect(page({ q: "needle", limit: 8, cursor: cursorOf(first) })).not.toHaveProperty("total");
    expect(found("needle").agent).toHaveLength(20);
  });

  it("binds a cursor to the words, and to them alone", () => {
    const { store, owner, page, cursorOf } = world(Array.from({ length: 9 }, () => "needle in straw"));
    const cursor = cursorOf(page({ q: "needle straw", limit: 2 }));
    const other = (input: Record<string, unknown>) =>
      store.walkOutstandingItems({ projectId: owner.id, limit: 2, cursor, ...input }).outcome;
    expect(other({ q: "needle" })).toBe("invalid_cursor");
    expect(other({})).toBe("invalid_cursor");
    expect(other({ q: " Needle  straw " })).toBe("outstanding_items");
    const plain = cursorOf(page({ limit: 2 }));
    expect(other({ q: "needle", cursor: plain })).toBe("invalid_cursor");
    expect(other({ q: " ", cursor: plain })).toBe("outstanding_items");
  });

  it("says on every answer which words it did not use", () => {
    const { store, owner, page, cursorOf } = world(Array.from({ length: 5 }, () => "a b c d e f g h"));
    const q = "a b c d e f g h ninth";
    const warnings = ["Only the first 8 search words were used; 1 more was ignored."];
    const first = page({ q, limit: 2 });
    expect(first).toMatchObject({ total: 5, warnings });
    expect(page({ q, limit: 2, cursor: cursorOf(first) })).toMatchObject({ warnings });
    expect(store.listOutstandingItemIds({ projectId: owner.id, q })).toMatchObject({ warnings });
    expect(store.listOutstandingItems({ projectId: owner.id, q })).toMatchObject({ warnings });
    expect(page({ q: "a" })).not.toHaveProperty("warnings");
  });
});
