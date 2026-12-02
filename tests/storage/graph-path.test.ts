import { describe, expect, it } from "vitest";
import { at, fixture } from "../helpers/repro-fixture.js";

type PathResult = {
  found: boolean;
  steps: Array<{ from: { id: string }; to: { id: string } }>;
  reason?: string;
  completeness: { state: string };
};

/** Two tracked projects; both endpoints link to a relay Session that is the oldest of the first project (#616). */
function relayFixture(sessionsInFirstProject: number) {
  const f = fixture();
  const first = f.project("first");
  const second = f.project("second");
  const relay = f.finalize(first, "relay", { completedAt: at(1), files: ["src/relay.ts"] });
  const from = f.finalize(first, "end-a", { completedAt: at(2), files: ["src/a.ts"] });
  for (let index = 0; index < sessionsInFirstProject - 2; index += 1) {
    f.finalize(first, `filler-${index}`, { completedAt: at(3, index), files: [`src/filler-${index % 7}.ts`] });
  }
  const to = f.finalize(second, "end-b", { completedAt: at(2), files: ["src/b.ts"] });
  f.store.linkSessions({ sessionId: from, relatedSessionId: relay, relation: "related", linked: true });
  f.store.linkSessions({ sessionId: to, relatedSessionId: relay, relation: "related", linked: true });
  const search = (includeDerived?: boolean): PathResult =>
    f.store.getGraphPath({ from: `session:${from}`, to: `session:${to}`, includeDerived }) as unknown as PathResult;
  return { f, relay, search };
}

describe("graph path search", () => {
  it.each([50, 51, 205])("finds the two-step path when the relay is among %i Sessions of its project", (count) => {
    const result = relayFixture(count).search();
    expect(result.found).toBe(true);
    expect(result.steps).toHaveLength(2);
    expect(result.completeness).toEqual({ state: "complete" });
  });

  it("answers complete when the only relay is voided and the whole graph was read", () => {
    const { f, relay, search } = relayFixture(51);
    f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at(9), relay);
    const result = search();
    expect(result.found).toBe(false);
    expect(result.completeness).toEqual({ state: "complete" });
  });

  it("says a missing path is only partial when the search ran out of budget", () => {
    const f = fixture();
    const first = f.project("big");
    const second = f.project("other");
    const start = f.finalize(first, "start", {
      completedAt: at(1),
      files: Array.from({ length: 20 }, (_, file) => `src/start-${file}.ts`),
    });
    for (let index = 0; index < 40; index += 1) {
      f.finalize(first, `wide-${index}`, {
        completedAt: at(2, index),
        files: Array.from({ length: 20 }, (_, file) => `src/wide-${index}-${file}.ts`),
      });
    }
    const far = f.finalize(second, "far", { completedAt: at(2), files: ["src/far.ts"] });
    const result = f.store.getGraphPath({ from: `session:${start}`, to: `session:${far}` }) as unknown as PathResult;
    expect(result.found).toBe(false);
    expect(result.completeness).toMatchObject({
      state: "partial",
      reason: "work_budget",
      unresumable: { window: "graph.pathSearch" },
    });
    expect(result.reason).toContain("不能當成兩者沒有關係");
  });

  it("answers complete when two unrelated Sessions are all there is", () => {
    const f = fixture();
    const first = f.project("one");
    const second = f.project("two");
    const left = f.finalize(first, "left", { completedAt: at(1), files: ["src/left.ts"] });
    const right = f.finalize(second, "right", { completedAt: at(1), files: ["src/right.ts"] });
    const result = f.store.getGraphPath({ from: `session:${left}`, to: `session:${right}` }) as unknown as PathResult;
    expect(result.found).toBe(false);
    expect(result.completeness).toEqual({ state: "complete" });
  });

  it("reports a node that is not in scope as complete", () => {
    const { search, f } = relayFixture(3);
    const result = f.store.getGraphPath({ from: "session:nope", to: "file:x:y" }) as unknown as PathResult;
    expect(result.found).toBe(false);
    expect(result.completeness).toEqual({ state: "complete" });
    expect(search().found).toBe(true);
  });

  it("walks a file path with colons and returns the nodes the graph read shapes", () => {
    const f = fixture();
    const owner = f.project("nodes");
    const session = f.finalize(owner, "n-1", { completedAt: at(1), files: ["src/a:b.ts"] });
    const evidence = f.store.attachEvidence({
      sessionId: session,
      kind: "test",
      reference: "pnpm test",
      summary: "ok",
    });
    const knowledge = f.store.recordKnowledge({
      projectRoot: owner.root,
      idempotencyKey: "n-k",
      kind: "pattern",
      title: "Pattern",
      body: "Body.",
      sessionId: session,
    });
    const evidenceNode = (evidence as unknown as { evidence: { id: string } }).evidence.id;
    const knowledgeNode = (knowledge as unknown as { knowledge: { id: string } }).knowledge.id;
    const result = f.store.getGraphPath({
      projectId: owner.id,
      from: `file:${owner.id}:src/a:b.ts`,
      to: `knowledge:${knowledgeNode}`,
    }) as unknown as PathResult;
    expect(result.found).toBe(true);
    expect(result.steps).toHaveLength(2);
    const graph = f.store.getGraph({ projectId: owner.id }) as unknown as {
      nodes: Array<{ id: string }>;
    };
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    for (const step of result.steps) {
      expect(step.from).toEqual(byId.get(step.from.id));
      expect(step.to).toEqual(byId.get(step.to.id));
    }
    const toEvidence = f.store.getGraphPath({
      projectId: owner.id,
      from: `knowledge:${knowledgeNode}`,
      to: `evidence:${evidenceNode}`,
    }) as unknown as PathResult;
    expect(toEvidence.steps).toHaveLength(2);
    for (const step of toEvidence.steps) expect(step.to).toEqual(byId.get(step.to.id));
  });

  it("keeps the bounded graph for derived edges and still marks a cut search partial", () => {
    const { search } = relayFixture(205);
    const result = search(true);
    expect(result.found).toBe(false);
    expect(result.completeness).toMatchObject({ state: "partial", unresumable: { window: "graph.pathSearch" } });
  });
});
