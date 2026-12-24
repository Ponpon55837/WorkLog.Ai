// Reproduction of #612, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { buildProjectionsIfAny } from "../../helpers/projections-if-any.js";
import { fixture, partialOf, seedKnowledge } from "../../helpers/repro-fixture.js";

describe("#612", () => {
  it("#612: a Knowledge record outside the newest 2,000 is returned or the read says it is partial", () => {
    const f = fixture();
    const { owner } = seedKnowledge(f, 2001, true);
    buildProjectionsIfAny(f.store);
    const result = f.store.recall({ projectRoot: owner.root, paths: ["src/special/widget.ts"], limit: 8 });
    expect(result.outcome).not.toBe("not_found");
    const hits = (result as unknown as { hits: Array<{ type: string; id: string }> }).hits;
    const found = hits.some((hit) => hit.type === "knowledge" && hit.id === "rk-0");
    expect(found || partialOf(result)).toBe(true);
  });
});
