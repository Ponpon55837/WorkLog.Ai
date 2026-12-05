import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MINIMUM_NODE_VERSION } from "../../packages/shared/src/index.js";
import { minimumNodeVersion, satisfiesNodeRange } from "../../scripts/standalone/node-range.mjs";

const ENGINES_NODE = (
  JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { engines: { node: string } }
).engines.node;

describe("Node.js minimum", () => {
  it("is written once: engines.node is the shared constant as a >= bound", () => {
    expect(ENGINES_NODE).toBe(`>=${MINIMUM_NODE_VERSION}`);
    expect(minimumNodeVersion(ENGINES_NODE)).toBe(MINIMUM_NODE_VERSION);
  });

  it("checks the real engines.node at the edges of the supported range", () => {
    const versions = ["22.23.5", "24.6.9", "24.14.0", "24.22.2", "v24.22.3", "24.23.0", "26.13.0"];
    expect(versions.map((version) => satisfiesNodeRange(ENGINES_NODE, version))).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
      true,
    ]);
  });

  it.each(["^24.7.0", ">=24.7.0 <27", ">=24", "24.x", ">=22.16.0 <23 || >=24.0.0"])(
    "refuses to read %s instead of letting every Node.js through",
    (range) => {
      expect(() => satisfiesNodeRange(range, "22.0.0")).toThrow(/engines\.node/);
    },
  );

  it("treats an unreadable Node.js version as too old", () => {
    expect(satisfiesNodeRange(ENGINES_NODE, "nightly")).toBe(false);
  });
});
