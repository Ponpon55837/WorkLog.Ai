import { describe, expect, it } from "vitest";
import { panelFillHeight } from "../../../apps/web/src/utils/panel-fill";

const metrics = {
  mainBottom: 900,
  bottomInset: 0,
  listTop: 300,
  trailingHeight: 0,
  footerHeight: 0,
  borderBottom: 0,
};

describe("panelFillHeight", () => {
  it("fills down to the bottom of the main area", () => {
    expect(panelFillHeight(metrics)).toBe(600);
  });

  it("leaves the content bottom padding as a gap below the panel", () => {
    expect(panelFillHeight({ ...metrics, bottomInset: 24 })).toBe(576);
  });

  it("subtracts the footer, trailing content and panel border", () => {
    expect(
      panelFillHeight({ ...metrics, bottomInset: 24, footerHeight: 48, trailingHeight: 10, borderBottom: 1 }),
    ).toBe(517);
  });

  it("rounds down to whole pixels", () => {
    expect(panelFillHeight({ ...metrics, listTop: 300.6 })).toBe(599);
  });
});
