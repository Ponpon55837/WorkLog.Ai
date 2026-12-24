import { describe, expect, it, vi } from "vitest";
import type { DisplayLanguage } from "../../plugins/work-intelligence/scripts/display-language.mjs";
import { computeMcpCompatibility } from "../../apps/mcp/src/build-compatibility.js";

const process_ = vi.hoisted(() => ({ language: "zh-TW" as DisplayLanguage }));
vi.mock("../../apps/mcp/src/server-language.js", () => ({ serverLanguage: () => process_.language }));

describe("the MCP compatibility id", () => {
  it("does not depend on the language of the process that computes it", async () => {
    process_.language = "zh-TW";
    const chinese = await computeMcpCompatibility();
    process_.language = "en-US";
    expect(await computeMcpCompatibility()).toEqual(chinese);
  });
});
