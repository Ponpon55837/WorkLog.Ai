import { describe, expect, it } from "vitest";
import { isSupportedNodeVersion, MINIMUM_NODE_VERSION } from "../../packages/shared/src/index.js";
import { satisfiesNodeRange } from "../../scripts/standalone/node-range.mjs";

describe("standalone Node.js range check", () => {
  it("agrees with the shared rule at the edges of the supported range", () => {
    const versions = ["22.23.5", "24.0.0", "24.6.9", "v24.7.0", "24.22.3", "26.13.0"];
    expect(versions.map((version) => satisfiesNodeRange(`>=${MINIMUM_NODE_VERSION}`, version))).toEqual(
      versions.map(isSupportedNodeVersion),
    );
  });

  it("reads partial bounds and lets an unreadable range or version through", () => {
    expect(satisfiesNodeRange(">=24", "24.0.0")).toBe(true);
    expect(satisfiesNodeRange(">=24.1", "24.0.9")).toBe(false);
    expect(satisfiesNodeRange("^24.0.0", "22.0.0")).toBe(true);
    expect(satisfiesNodeRange(`>=${MINIMUM_NODE_VERSION}`, "nightly")).toBe(true);
  });
});
