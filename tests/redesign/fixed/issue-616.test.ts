// Reproduction of #616, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { fixture, at } from "../../helpers/repro-fixture.js";

describe("#616", () => {
  it("#616: a path through the oldest Session of a busy project is found", () => {
    const f = fixture();
    const owner = f.project("path");
    f.finalize(owner, "p-relay", { completedAt: at(1), files: ["src/relay/x.ts", "src/relay/y.ts"] });
    const files = Array.from({ length: 18 }, (_, index) => `src/relay/file-${index}.ts`);
    for (let index = 0; index < 50; index += 1) f.finalize(owner, `p-${index}`, { completedAt: at(2, index), files });
    const result = f.store.getGraphPath({
      projectId: owner.id,
      from: `file:${owner.id}:src/relay/x.ts`,
      to: `file:${owner.id}:src/relay/y.ts`,
    });
    expect((result as { found?: boolean }).found).toBe(true);
  });
});
