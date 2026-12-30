import { describe, expect, it } from "vitest";
import { toastBottomOffset } from "../../../apps/web/src/utils/toast-offset";

const base = {
  host: { left: 864, right: 1264, height: 60 },
  viewportHeight: 800,
  baseOffset: 16,
  gap: 8,
};

describe("toastBottomOffset", () => {
  it("keeps the base offset when nothing sits under the toasts", () => {
    expect(toastBottomOffset({ ...base, obstacles: [] })).toBe(16);
  });

  it("lifts the toasts above a pager they would cover", () => {
    const pager = { left: 272, right: 1238, top: 731, bottom: 776, weight: 1 };

    expect(toastBottomOffset({ ...base, obstacles: [pager] })).toBe(77);
  });

  it("clears a pager that wrapped onto two lines", () => {
    const pager = { left: 272, right: 1238, top: 695, bottom: 776, weight: 1 };

    expect(toastBottomOffset({ ...base, obstacles: [pager] })).toBe(113);
  });

  it("ignores a pager beside the toasts or above them", () => {
    const beside = { left: 0, right: 600, top: 731, bottom: 776, weight: 1 };
    const above = { left: 272, right: 1238, top: 300, bottom: 345, weight: 1 };

    expect(toastBottomOffset({ ...base, obstacles: [beside, above] })).toBe(16);
  });

  it("ignores a pager scrolled below the viewport", () => {
    const below = { left: 272, right: 1238, top: 820, bottom: 865, weight: 1 };

    expect(toastBottomOffset({ ...base, obstacles: [below] })).toBe(16);
  });

  describe("on a phone", () => {
    const phone = { host: { left: 16, right: 374, height: 192 }, viewportHeight: 844, baseOffset: 81, gap: 8 };
    const dialog = (top: number, bottom: number) => [
      { left: 16, right: 374, top, bottom, weight: 1 },
      { left: 16, right: 374, top, bottom: top + 60, weight: 2 },
      { left: 16, right: 374, top: bottom - 58, bottom, weight: 2 },
    ];

    it("moves three toasts above a small dialog they would cover the buttons of", () => {
      expect(toastBottomOffset({ ...phone, obstacles: dialog(210, 658) })).toBe(642);
    });

    it("covers the body rather than a bar when there is no room outside the dialog", () => {
      expect(toastBottomOffset({ ...phone, obstacles: dialog(16, 800) })).toBe(844 - 742 + 8);
    });

    it("never leaves the view, not even with toasts higher than it", () => {
      for (const height of [0, 192, 700, 900]) {
        const host = { ...phone.host, height };
        for (const obstacles of [dialog(210, 658), dialog(16, 828), []]) {
          const offset = toastBottomOffset({ ...phone, host, obstacles });
          expect(offset).toBeGreaterThanOrEqual(phone.baseOffset);
          expect(offset).toBeLessThanOrEqual(Math.max(phone.baseOffset, phone.viewportHeight - height));
        }
      }
    });
  });

  it("covers a pager in the middle rather than the panel's bar above it", () => {
    const bar = { left: 0, right: 700, top: 0, bottom: 56, weight: 2 };
    const pager = { left: 0, right: 700, top: 190, bottom: 235, weight: 1 };
    const low = { host: { left: 284, right: 684, height: 173 }, viewportHeight: 375, baseOffset: 81, gap: 8 };

    const offset = toastBottomOffset({ ...low, obstacles: [bar, pager] });

    expect(375 - offset - 173).toBeGreaterThanOrEqual(56);
  });
});
