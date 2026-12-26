import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadText } from "../../../apps/web/src/utils/download";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("downloadText", () => {
  it("hands the text to a named download and releases the URL even when the click throws", () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fiction");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const anchor = { href: "", download: "", click: vi.fn() };
    vi.stubGlobal("document", { createElement: () => anchor });

    downloadText("# Harbour", "harbour.md");
    expect(anchor).toMatchObject({ href: "blob:fiction", download: "harbour.md" });
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:fiction");

    anchor.click.mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => downloadText("x", "x.json", "application/json")).toThrow("blocked");
    expect(revoke).toHaveBeenCalledTimes(2);
  });
});
