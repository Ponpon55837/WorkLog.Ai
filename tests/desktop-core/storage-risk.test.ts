import { describe, expect, it } from "vitest";
import { resolveDbSource } from "../../packages/desktop-core/src/db-source/resolve.js";

describe("resolveDbSource with a storage classifier", () => {
  it("attaches a verdict to every existing group, and unknown when the classifier throws", async () => {
    const candidates = [
      { absolutePath: "/a/one.db", kind: "default-location", label: "x" },
      { absolutePath: "/a/two.db", kind: "default-location", label: "y" },
    ] as never;
    const resolution = await resolveDbSource({
      candidates,
      platform: "linux",
      probe: async () => ({ status: "ok" }) as never,
      classifyStorage: async (p) => {
        if (p.endsWith("two.db")) throw new Error("boom");
        return { risk: "removable", evidence: [], symlinked: false };
      },
    });
    const byPath = Object.fromEntries(resolution.groups.map((g) => [g.absolutePath, g.storageRisk?.risk]));
    expect(byPath).toEqual({ "/a/one.db": "removable", "/a/two.db": "unknown" });
  });
});
