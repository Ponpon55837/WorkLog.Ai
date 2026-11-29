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
    const pager = { left: 272, right: 1238, top: 731, bottom: 776 };

    expect(toastBottomOffset({ ...base, obstacles: [pager] })).toBe(77);
  });

  it("clears a pager that wrapped onto two lines", () => {
    const pager = { left: 272, right: 1238, top: 695, bottom: 776 };

    expect(toastBottomOffset({ ...base, obstacles: [pager] })).toBe(113);
  });

  it("ignores a pager beside the toasts or above them", () => {
    const beside = { left: 0, right: 600, top: 731, bottom: 776 };
    const above = { left: 272, right: 1238, top: 300, bottom: 345 };

    expect(toastBottomOffset({ ...base, obstacles: [beside, above] })).toBe(16);
  });

  it("ignores a pager scrolled below the viewport", () => {
    const below = { left: 272, right: 1238, top: 820, bottom: 865 };

    expect(toastBottomOffset({ ...base, obstacles: [below] })).toBe(16);
  });
});
