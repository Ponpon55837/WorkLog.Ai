// Reproduction of #657, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { buildProjectionsIfAny } from "../../helpers/projections-if-any.js";
import { fixture, at } from "../../helpers/repro-fixture.js";

describe("#657", () => {
  it("#657: two projects that tie on every sort key list each hotspot once", () => {
    const f = fixture();
    for (const name of ["tie-a", "tie-b"]) {
      const owner = f.project(name);
      for (const hour of [10, 11])
        f.finalize(owner, `${name}-${hour}`, { completedAt: at(5, hour), files: ["src/tie/shared.ts"] });
    }
    buildProjectionsIfAny(f.store);
    const result = f.store.getHotspots({ limit: 20 });
    if (result.outcome !== "hotspots") throw new Error("Unexpected hotspot outcome.");
    const keys = result.items.map((item) => `${item.projectId}\n${item.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(2);
  });
});
