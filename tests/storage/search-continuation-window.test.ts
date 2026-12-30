import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SearchRepository } from "../../packages/storage/src/search-repository.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

type Ranked = { doc: { type: "session" | "knowledge"; id: string }; score: number };
const resources: Array<{ root: string; store: WorkIntelligenceStore }> = [];

afterEach(() => {
  for (const { root, store } of resources.splice(0)) {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

function sessions(count: number) {
  const root = mkdtempSync(join(tmpdir(), "wi-continuation-"));
  const store = new WorkIntelligenceStore(":memory:");
  resources.push({ root, store });
  const project = store.addProject("Continuation orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const ids = Array.from({ length: count }, (_, index) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `continuation-${index}`,
      title: `Continuation Session ${index}`,
      summary: "Synthetic work.",
      completedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result.session.id;
  });
  return { store, ids };
}

describe("search.continuation window (signal exact)", () => {
  it("re-orders inside the first 100 ranked rows and returns all 101, each once", () => {
    const { store, ids } = sessions(101);
    // ids[50] continues ids[0], inside the window; ids[100] continues ids[1], outside it.
    for (const [later, earlier] of [
      [ids[50]!, ids[0]!],
      [ids[100]!, ids[1]!],
    ] as const) {
      const linked = store.linkSessions(
        {
          sessionId: later,
          relatedSessionId: earlier,
          relation: "continues",
          linked: true,
        },
        "agent",
      );
      expect(linked.outcome).toBe("session_link_updated");
    }
    const ranked: Ranked[] = ids.map((id, index) => ({ doc: { type: "session", id }, score: 1000 - index }));
    const repository = new SearchRepository(store.databaseHandle) as unknown as {
      preferContinuations(entries: Ranked[]): Ranked[];
    };
    const order = repository.preferContinuations(ranked).map((entry) => entry.doc.id);

    expect(order).toHaveLength(101);
    expect(new Set(order).size).toBe(101);
    expect([...order].sort()).toEqual([...ids].sort());
    expect(order.slice(0, 2)).toEqual([ids[50], ids[0]]);
    // The 101st row is past the window: it keeps its rank position at the end instead of moving above ids[1].
    expect(order.at(-1)).toBe(ids[100]);
  });
});
