// Reproduction of #651, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { fixture, at } from "../../helpers/repro-fixture.js";

describe("#651", () => {
  it("#651: a graph walk reaches every changed-file edge and the saved Session link", () => {
    const f = fixture();
    const owner = f.project("graph");
    const files = Array.from({ length: 18 }, (_, index) => `src/graph/file-${index}.ts`);
    const ids = Array.from({ length: 50 }, (_, index) =>
      f.finalize(owner, `g-${index}`, { completedAt: at(1, index), files }),
    );
    f.store.linkSessions({ sessionId: ids[1]!, relatedSessionId: ids[0]!, relation: "related", linked: true }, "agent");
    const edges = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 400; page += 1) {
      const result = f.store.getGraph({ projectId: owner.id, pageSize: 180, cursor });
      if (result.outcome !== "graph") throw new Error("Unexpected graph outcome.");
      for (const edge of result.edges) edges.add(`${edge.kind}|${edge.from}|${edge.to}`);
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    const changed = [...edges].filter((edge) => edge.startsWith("changed_file|")).length;
    expect(changed).toBe(50 * 18);
    expect([...edges].some((edge) => edge.startsWith("session_link|"))).toBe(true);
  });
});
