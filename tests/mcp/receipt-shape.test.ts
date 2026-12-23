import { describe, expect, it } from "vitest";
import { toFinalizeReceipt } from "../../apps/mcp/src/finalize-receipt.js";
import { COUNT, ID, Receipt, boundOf, codeOf, displayText, oneOf } from "../../apps/mcp/src/receipt-shape.js";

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
        reasons: [{ id: UUID(3), list: "resolved", code: "held_by_cleanup", requestId }],
      },
    });
    expect(toFinalizeReceipt({}, finalized(warnings(UUID(4)))).unresolved).toEqual({
      items: [{ id: UUID(3), list: "resolved", code: "held_by_cleanup", requestId: UUID(4) }],
    });
    expect(toFinalizeReceipt({}, finalized(warnings(WIDE_ID))).unresolved).toEqual({ omitted: 1 });
  });
});
