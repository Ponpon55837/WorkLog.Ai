import { describe, expect, it } from "vitest";
import {
  heldScrollTop,
  rowAt,
  rowKeys,
  rowLayout,
  spacerShift,
  type RowKey,
} from "../../../apps/web/src/utils/row-layout";

const ESTIMATE = 96;
const COUNTS = [1, 100, 2_000];

function range(count: number, first = 0): number[] {
  return Array.from({ length: count }, (_, index) => first + index);
}

function layoutOf(keys: readonly RowKey[], height: (key: RowKey) => number) {
  return rowLayout(keys, new Map(keys.map((key) => [key, height(key)])), ESTIMATE);
}

const HEIGHTS: Record<string, (key: RowKey) => number> = {
  "larger than the estimate": () => 240.5,
  "smaller than the estimate": () => 40.25,
  mixed: (key) => [40, 96, 310.5][Number(key) % 3]!,
};

describe("rowAt", () => {
  it.each(COUNTS)("finds the row that holds an offset among %i rows", (count) => {
    const layout = layoutOf(range(count), HEIGHTS.mixed!);
    for (const row of [0, Math.floor(count / 2), count - 1]) {
      expect(rowAt(layout, layout.offsets[row]!)).toBe(row);
      expect(rowAt(layout, layout.offsets[row + 1]! - 0.5)).toBe(row);
    }
    expect(rowAt(layout, -10)).toBe(0);
    expect(rowAt(layout, Number.MAX_SAFE_INTEGER)).toBe(count - 1);
  });

  it("answers 0 for an empty list", () => {
    expect(rowAt(rowLayout([], new Map(), ESTIMATE), 50)).toBe(0);
  });
});

describe("heldScrollTop", () => {
  for (const [name, height] of Object.entries(HEIGHTS)) {
    it.each(COUNTS)(`keeps the first row in view when rows turn out ${name}, among %i`, (count) => {
      const keys = range(count);
      const estimated = rowLayout(keys, new Map(), ESTIMATE);
      const measured = rowLayout(keys, new Map(keys.map((key) => [key, height(key)])), ESTIMATE);
      for (const row of [0, Math.floor(count / 2), count - 1]) {
        const top = estimated.offsets[row]! + 30;
        const held = heldScrollTop(estimated, measured, top);
        expect(held - measured.offsets[row]!).toBeCloseTo(30);
        expect(heldScrollTop(measured, measured, held)).toBeCloseTo(held);
      }
    });
  }

  it.each([
    ["one more above", [-1, ...range(100)]],
    ["one less above", range(99, 1)],
    ["one more below", range(101)],
    ["another order", [70, ...range(70), ...range(29, 71)]],
  ])("keeps the first row in view when the list is read again with %s", (_, next) => {
    const before = layoutOf(range(100), HEIGHTS.mixed!);
    const after = layoutOf(next, HEIGHTS.mixed!);
    const top = before.offsets[50]! + 12;
    expect(heldScrollTop(before, after, top) - after.offsets[next.indexOf(50)]!).toBeCloseTo(12);
  });

  it("keeps the next row in place when the first row in view is gone, and the one above at the end", () => {
    const before = layoutOf(range(10), () => 100);
    const without5 = layoutOf(
      range(10).filter((key) => key !== 5),
      () => 100,
    );
    expect(heldScrollTop(before, without5, 530)).toBe(430);
    expect(
      heldScrollTop(
        before,
        layoutOf(range(5), () => 100),
        530,
      ),
    ).toBe(530);
  });

  it("stays at the top, where a new first row shows", () => {
    const before = layoutOf(range(10), () => 100);
    const after = layoutOf([-1, ...range(10)], () => 100);
    expect(heldScrollTop(before, after, 0)).toBe(0);
    expect(heldScrollTop(before, after, 1)).toBe(101);
  });

  it("starts a list that shares no row, or follows an empty one, at its top", () => {
    const page = layoutOf(range(10), () => 100);
    expect(
      heldScrollTop(
        page,
        layoutOf(range(10, 10), () => 100),
        530,
      ),
    ).toBe(0);
    expect(
      heldScrollTop(
        page,
        layoutOf([], () => 100),
        530,
      ),
    ).toBe(0);
    expect(
      heldScrollTop(
        layoutOf([], () => 100),
        page,
        0,
      ),
    ).toBe(0);
  });
});

describe("spacerShift", () => {
  const height = 400;
  const overscan = 4;

  it.each([0, ...COUNTS])("never asks for a spacer below 0 or for rows past an end, among %i rows", (count) => {
    const layout = layoutOf(range(count), HEIGHTS.mixed!);
    const total = layout.offsets.at(-1)!;
    const end = Math.max(0, total - height);
    for (const top of [0, Math.min(1, end), end / 3, end / 2, Math.max(0, end - 1), end]) {
      for (const wanted of [-1e6, -700, -30, 0, 30, 700, 1e6]) {
        const shift = spacerShift(layout, { top, height, overscan }, wanted);
        const first = Math.max(0, rowAt(layout, top + shift) - overscan);
        const last = Math.min(count, rowAt(layout, top + shift + height) + overscan + 1);
        expect(layout.offsets[first]! - shift).toBeGreaterThanOrEqual(0);
        expect(total - layout.offsets[last]! + shift).toBeGreaterThanOrEqual(0);
        expect(top + shift).toBeGreaterThanOrEqual(0);
        expect(top + shift).toBeLessThanOrEqual(end);
        expect(Math.abs(shift)).toBeLessThanOrEqual(Math.abs(wanted));
      }
    }
  });

  it("is what was wanted in the middle and 0 at both ends", () => {
    const layout = layoutOf(range(100), () => 100);
    expect(spacerShift(layout, { top: 5_000, height, overscan }, 250)).toBe(250);
    expect(spacerShift(layout, { top: 5_000, height, overscan }, -250)).toBe(-250);
    expect(spacerShift(layout, { top: 0, height, overscan }, 250)).toBe(0);
    expect(spacerShift(layout, { top: 0, height, overscan }, -250)).toBeCloseTo(0);
    expect(spacerShift(layout, { top: 9_600, height, overscan }, 250)).toBe(0);
  });
});

describe("rowKeys", () => {
  it("uses the given key", () => {
    expect(rowKeys([{ id: "b" }, { id: "a" }], (item) => item.id)).toEqual(["b", "a"]);
  });

  it("knows a row without a key by its content, wherever it moves, and tells copies apart", () => {
    const [first, second, copy] = rowKeys(["plum", "pear", "plum"]);
    expect(new Set([first, second, copy]).size).toBe(3);
    expect(rowKeys(["new", "plum", "pear"]).slice(1)).toEqual([first, second]);
  });
});
