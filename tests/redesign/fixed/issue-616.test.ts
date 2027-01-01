// Reproduction of #616, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { fixture, at } from "../../helpers/repro-fixture.js";
import { eventually } from "../../helpers/eventually.js";

describe("#616", () => {
  it("#616: a path through the oldest Session of a busy project is found", async () => {
    const f = fixture();
    const owner = f.project("path");
    f.finalize(owner, "p-relay", { completedAt: at(1), files: ["src/relay/x.ts", "src/relay/y.ts"] });
    const files = Array.from({ length: 18 }, (_, index) => `src/relay/file-${index}.ts`);
    for (let index = 0; index < 50; index += 1) f.finalize(owner, `p-${index}`, { completedAt: at(2, index), files });
    // Since #659 a file's Sessions come from an index a running process builds; the base ref has none to build or await.
    (f.store as { startProjectionSweep?: () => void }).startProjectionSweep?.();
    const result = await eventually(() => {
      const answer = f.store.getGraphPath({
        projectId: owner.id,
        from: `file:${owner.id}:src/relay/x.ts`,
        to: `file:${owner.id}:src/relay/y.ts`,
      }) as { found?: boolean; completeness?: { state: string } };
      expect(answer.completeness?.state).not.toBe("pending");
      return answer;
    });
    expect(result.found).toBe(true);
  });
});
