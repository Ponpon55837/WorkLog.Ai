import { describe, expect, it } from "vitest";
import { at, fixture } from "../helpers/repro-fixture.js";

function walk(maxEdges: number | undefined, pageSize: number) {
  const f = fixture();
  const owner = f.project("walk");
  const files = ["a.ts", "b.ts", "c.ts", "d.ts"];
  const ids = Array.from({ length: 6 }, (_, index) =>
    f.finalize(owner, `w-${index}`, { completedAt: at(1, index), files }),
  );
  f.store.linkSessions({ sessionId: ids[2]!, relatedSessionId: ids[1]!, relation: "related", linked: true });
  const edges = new Map<string, number>();
  let cursor: string | undefined;
  let pages = 0;
  for (; pages < 500; pages += 1) {
    const result = f.store.getGraph({ projectId: owner.id, pageSize, maxEdges, cursor });
    if (result.outcome !== "graph") throw new Error("Unexpected graph outcome.");
    for (const edge of result.edges) edges.set(edge.id, (edges.get(edge.id) ?? 0) + 1);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return { edges, pages };
}

describe("a graph walk", () => {
  it.each([2, 3, 5, 360])("reaches every edge when a page holds at most %i edges", (maxEdges) => {
    const { edges, pages } = walk(maxEdges, 40);
    expect(pages).toBeLessThan(500);
    expect([...edges.keys()].filter((id) => id.startsWith("changed-file:"))).toHaveLength(24);
    expect([...edges.keys()].filter((id) => id.startsWith("contains:"))).toHaveLength(6);
    expect([...edges.keys()].filter((id) => id.startsWith("session_link:"))).toHaveLength(1);
  });

  it("ends when pages are small in nodes and edges at once", () => {
    const { edges, pages } = walk(2, 3);
    expect(pages).toBeLessThan(500);
    expect([...edges.keys()].filter((id) => id.startsWith("changed-file:"))).toHaveLength(24);
  });
});
