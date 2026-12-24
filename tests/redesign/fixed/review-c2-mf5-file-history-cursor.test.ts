// Reproduction of C2 must-fix 5: the file history cursor was its own unbound codec ({ completedAt, id }), so a cursor
// written for one path read another path's Sessions from that position instead of being refused.
import { describe, expect, it } from "vitest";
import { fixture } from "../../helpers/repro-fixture.js";
import { buildProjectionsIfAny } from "../../helpers/projections-if-any.js";

describe("review C2 MF5: file history cursor bound to its list", () => {
  it("review C2 MF5: a cursor written for one path is refused for another path", () => {
    const f = fixture();
    buildProjectionsIfAny(f.store);
    const owner = f.project("history");
    for (let index = 0; index < 3; index += 1)
      f.finalize(owner, `both-${index}`, {
        completedAt: `2026-01-0${index + 1}T12:00:00.000Z`,
        files: ["src/beam.ts", "src/lens.ts"],
      });
    const first = f.store.getFileHistory({ projectRoot: owner.root, paths: ["src/beam.ts"], limit: 1 });
    if (first.outcome !== "file_history") throw new Error("Expected file history.");
    // The base build put the cursor beside `recent`; this build puts it in the page's completeness.
    const entry = first.files[0] as unknown as {
      nextCursor?: string;
      recent: { completeness?: { nextCursor?: string } };
    };
    const cursor = entry.nextCursor ?? entry.recent.completeness?.nextCursor;
    expect(cursor).toEqual(expect.any(String));
    const other = f.store.getFileHistory({ projectRoot: owner.root, paths: ["src/lens.ts"], limit: 1, cursor });
    expect(other.outcome).toBe("invalid_cursor");
  });
});
