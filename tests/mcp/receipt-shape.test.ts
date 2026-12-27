import { describe, expect, it } from "vitest";
import { toFinalizeReceipt } from "../../apps/mcp/src/finalize-receipt.js";
import {
  PRIVATE_TAGS,
  REDACTIONS,
  putPrivateTags,
  putRedactions,
  storedInstant,
} from "../../apps/mcp/src/receipt-blocks.js";
import {
  COUNT,
  ID,
  Receipt,
  UNKNOWN_CODE,
  boundOf,
  codeOf,
  displayText,
  groupBy,
  groupsOf,
  oneOf,
} from "../../apps/mcp/src/receipt-shape.js";

type Result = Parameters<typeof toFinalizeReceipt>[1];
const UUID = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const WIDE_ID = "\u0001".repeat(40);

function finalized(overrides: Record<string, unknown>, session: Record<string, unknown> = {}) {
  return {
    outcome: "finalized",
    duplicate: false,
    position: "main",
    session: { id: UUID(1), projectId: UUID(2), changedFiles: [], verification: { status: "passed" }, ...session },
    ...overrides,
  } as unknown as Result;
}

describe("receipt shape", () => {
  it("says a time that is held and unreadable, and nothing of one that is absent", () => {
    expect(storedInstant(undefined)).toBeUndefined();
    expect(storedInstant(null)).toBeUndefined();
    expect(storedInstant("")).toBe(UNKNOWN_CODE);
    expect(storedInstant("not a time")).toBe(UNKNOWN_CODE);
    expect(storedInstant("2026-09-20T00:00:00.000Z")).toBe("2026-09-20T00:00:00.000Z");
  });

  it("writes a leaf within its width and leaves a wider one out", () => {
    const shape = { id: ID, nested: { total: COUNT } } as const;
    const receipt = new Receipt(shape);
    receipt.put("id", UUID(1));
    receipt.put("nested.total", 12);
    expect(receipt.value).toEqual({ id: UUID(1), nested: { total: 12 } });
    const wide = new Receipt(shape);
    wide.put("id", WIDE_ID);
    expect(wide.value).toEqual({});
    expect(boundOf(shape)).toBe(`{"id":,"nested":{"total":}}`.length + ID.width + COUNT.width);
    // @ts-expect-error a path the shape does not name does not compile
    expect(() => receipt.put("nested.other", 1)).toThrow();
  });

  it("a code from data is one of the table's, or the one code for all others", () => {
    const leaf = oneOf("a", "b");
    expect(codeOf(leaf, "b")).toBe("b");
    expect(codeOf(leaf, "\u0001".repeat(9))).toBe("other");
    const receipt = new Receipt({ code: leaf } as const);
    receipt.put("code", "a code of a newer version");
    expect(receipt.value).toEqual({ code: "other" });
    expect(JSON.stringify(receipt.value.code).length).toBeLessThanOrEqual(leaf.width);
  });

  it("codes to positions: the bound is the widest object, and it is written whole", () => {
    const codes = ["first", "second", "third"];
    const element = { width: 2 };
    const leaf = groupsOf(codes, element, 6);
    const shape = { groups: leaf } as const;
    // Six two-digit positions under three codes: every key, bracket and comma of the widest object. One comma for each
    // position is counted, and the last of each code has none.
    const receipt = new Receipt(shape);
    const entries = [10, 11, 12, 13, 14, 15].map((position) => [codes[position % 3]!, position] as const);
    receipt.put("groups", groupBy(leaf, entries));
    expect(receipt.value).toEqual({ groups: { first: [12, 15], second: [10, 13], third: [11, 14] } });
    expect(JSON.stringify(receipt.value.groups).length).toBe(leaf.width - codes.length);
    expect(leaf.width).toBe(2 + (5 + 5) + (6 + 5) + (5 + 5) + 2 + 6 * 3);
    expect(groupBy(leaf, [])).toBeUndefined();
    const open = groupsOf([...codes, UNKNOWN_CODE], element, 6);
    expect(groupBy(open, [["\u0001".repeat(30_000), 3] as const])).toEqual({ other: [3] });
  });

  it("masked values are counted by kind, and a kind of another version is in the total", () => {
    const write = (redactions: unknown) => {
      const receipt = new Receipt({ redactions: REDACTIONS } as const);
      putRedactions(receipt, redactions as Parameters<typeof putRedactions>[1]);
      return receipt.value;
    };
    expect(write({ total: 3, byKind: { jwt: 2, ["\u0001".repeat(30_000)]: 1 } })).toEqual({
      redactions: { total: 3, byKind: { jwt: 2 } },
    });
    expect(write({ total: 0, byKind: {} })).toEqual({});
    expect(write(undefined)).toEqual({});
    expect(write({ total: 1 })).toEqual({ redactions: { total: 1 } });
  });

  it("private tags name the field paths, and count a name that is none", () => {
    const write = (tags: unknown) => {
      const receipt = new Receipt({ privateTagWarnings: PRIVATE_TAGS } as const);
      putPrivateTags(receipt, tags as Parameters<typeof putPrivateTags>[1]);
      expect(JSON.stringify(receipt.value).length).toBeLessThanOrEqual(boundOf({ privateTagWarnings: PRIVATE_TAGS }));
      return receipt.value.privateTagWarnings;
    };
    expect(write({ fields: ["workSummary.verification", "gaps[3]"], unclosed: 2, stray: 1 })).toEqual({
      fields: ["workSummary.verification", "gaps[3]"],
      unclosed: 2,
      stray: 1,
    });
    // Ten names of the widest path are all written.
    const widest = Array.from({ length: 10 }, () => "a".repeat(40));
    expect(write({ fields: widest, unclosed: 10 })).toEqual({ fields: widest, unclosed: 10 });
    // An imported log entry can hold any text, and any number of them.
    expect(write({ fields: ["summary", "\u0001".repeat(30_000), "a b"], unclosed: 3 })).toEqual({
      fields: ["summary"],
      fieldsOmitted: 2,
      unclosed: 3,
    });
    expect(write({ fields: Array(12).fill("title"), unclosed: 12 })).toMatchObject({ fieldsOmitted: 2 });
    expect(write({ fields: "summary", unclosed: 1 })).toEqual({ fields: [], unclosed: 1 });
    expect(write(undefined)).toBeUndefined();
  });

  it("display text is cut at 200 characters of JSON text", () => {
    expect(displayText("x".repeat(200))).toEqual({ text: "x".repeat(200), truncated: false });
    expect(displayText("x".repeat(201))).toEqual({ text: `${"x".repeat(199)}…`, truncated: true });
    expect(displayText("\u0001".repeat(120))).toEqual({ text: `${"\u0001".repeat(33)}…`, truncated: true });
  });
});

describe("an id too wide for the finalize receipt never disappears without a mark", () => {
  it("the project a record went to", () => {
    const shown = toFinalizeReceipt({}, finalized({ attributed: true })).session as Record<string, unknown>;
    expect(shown).toMatchObject({ id: UUID(1), projectId: UUID(2) });
    expect(shown).not.toHaveProperty("idOmitted");
    const wide = toFinalizeReceipt({}, finalized({ attributed: true }, { projectId: WIDE_ID })).session;
    expect(wide).toMatchObject({ id: UUID(1), idOmitted: "too_wide" });
    expect(wide).not.toHaveProperty("projectId");
  });

  it("the cleanup request that holds an item: the item is counted as not listed", () => {
    const warnings = (requestId: string) => ({
      outstandingItemWarnings: {
        unresolvedIds: [UUID(3)],
        reasons: [{ id: UUID(3), list: "resolvedOutstandingItemIds", code: "held_by_cleanup", requestId }],
      },
    });
    expect(toFinalizeReceipt({}, finalized(warnings(UUID(4)))).unresolved).toEqual({
      items: [{ id: UUID(3), list: "resolvedOutstandingItemIds", code: "held_by_cleanup", requestId: UUID(4) }],
    });
    expect(toFinalizeReceipt({}, finalized(warnings(WIDE_ID))).unresolved).toEqual({ omitted: 1 });
  });
});
