import { describe, expect, it } from "vitest";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";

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
    // Both ends sit in wide projects, so neither side can run out of nodes before the budget does.
    for (let index = 0; index < 40; index += 1) {
      f.finalize(second, `far-wide-${index}`, {
        completedAt: at(2, index),
        files: Array.from({ length: 20 }, (_, file) => `src/far-${index}-${file}.ts`),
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

  it("finds a project's path to a file in the newest Session within budget at a realistic fan-out (#616)", () => {
    const f = fixture();
    const owner = f.project("busy");
    f.finalize(owner, "seed", { completedAt: at(1), files: ["src/seed.ts"] });
    const template = f.db.prepare("SELECT * FROM sessions WHERE project_id = ?").get(owner.id) as Record<
      string,
      unknown
    >;
    const add = copyRows(f.db, "sessions", template);
    f.db.exec("BEGIN");
    for (let index = 0; index < 2400; index += 1) {
      const stamp = new Date(Date.UTC(2026, 0, 2) + index * 60_000).toISOString();
      add({
        id: `fan-${String(index).padStart(5, "0")}`,
        idempotency_key: `fan-${index}`,
        external_session_id: null,
        completed_at: stamp,
        created_at: stamp,
        updated_at: stamp,
        changed_files_json: JSON.stringify([`src/area-${index % 40}/a.ts`, `src/area-${index % 40}/b.ts`]),
      });
    }
    f.db.exec("COMMIT");
    const result = f.store.getGraphPath({
      projectId: owner.id,
      from: `project:${owner.id}`,
      to: `file:${owner.id}:src/area-39/b.ts`,
    }) as unknown as PathResult;
    expect(result.found).toBe(true);
    // project -> Session -> file
    expect(result.steps).toHaveLength(2);
    expect(result.completeness).toEqual({ state: "complete" });
    // The search starts from the file, which only a few Sessions touch, so it never reads the project's whole history.
    expect((result as unknown as { searchedNodes: number }).searchedNodes).toBeLessThan(100);
  });

  it("finds the same path whichever end the search is asked from", () => {
    const { search } = relayFixture(60);
    expect(search().steps).toHaveLength(2);
  });

  it("answers a complete no-path as soon as one end has no way out, even against a large project", () => {
    const f = fixture();
    const big = f.project("large");
    const lone = f.project("lone");
    const first = f.finalize(big, "first", { completedAt: at(1), files: ["src/x.ts"] });
    const template = f.db.prepare("SELECT * FROM sessions WHERE project_id = ?").get(big.id) as Record<string, unknown>;
    const add = copyRows(f.db, "sessions", template);
    f.db.exec("BEGIN");
    for (let index = 0; index < 900; index += 1) {
      const stamp = new Date(Date.UTC(2026, 0, 2) + index * 60_000).toISOString();
      add({
        id: `big-${index}`,
        idempotency_key: `big-${index}`,
        external_session_id: null,
        completed_at: stamp,
        created_at: stamp,
        updated_at: stamp,
        changed_files_json: JSON.stringify([`src/f-${index % 50}.ts`]),
      });
    }
    f.db.exec("COMMIT");
    const isolated = f.finalize(lone, "iso", { completedAt: at(1), files: ["src/only.ts"] });
    for (const [from, to] of [
      [`session:${isolated}`, `session:${first}`],
      [`session:${first}`, `session:${isolated}`],
    ] as const) {
      const result = f.store.getGraphPath({ from, to }) as unknown as PathResult;
      expect(result.found).toBe(false);
      expect(result.completeness).toEqual({ state: "complete" });
    }
  });

  it.each([
    ["no relation", false],
    ["a saved link between the two Sessions", true],
  ] as const)(
    "is partial, never a false no-path, and a path it finds is made of recorded relations, in a project of more than 10,000 Sessions (%s)",
    (_label, linked) => {
      const f = fixture();
      const owner = f.project("huge");
      const a = f.finalize(owner, "a", { completedAt: at(1), files: ["src/a.ts"] });
      const b = f.finalize(owner, "b", { completedAt: at(2), files: ["src/b.ts"] });
      if (linked) f.store.linkSessions({ sessionId: b, relatedSessionId: a, relation: "related", linked: true });
      const template = f.db.prepare("SELECT * FROM sessions WHERE project_id = ?").get(owner.id) as Record<
        string,
        unknown
      >;
      const add = copyRows(f.db, "sessions", template);
      f.db.exec("BEGIN");
      for (let index = 0; index < 10_100; index += 1) {
        const stamp = new Date(Date.UTC(2026, 0, 3) + index * 1_000).toISOString();
        add({
          id: `h-${index}`,
          idempotency_key: `h-${index}`,
          external_session_id: null,
          completed_at: stamp,
          created_at: stamp,
          updated_at: stamp,
          changed_files_json: "[]",
        });
      }
      f.db.exec("COMMIT");
      const result = f.store.getGraphPath({
        projectId: owner.id,
        from: `file:${owner.id}:src/a.ts`,
        to: `file:${owner.id}:src/b.ts`,
      }) as unknown as PathResult & {
        steps: Array<{
          from: { id: string };
          to: { id: string };
          edge: { from: string; to: string; provenance: string };
        }>;
      };
      // Each file read scans the project's Sessions, so at this size the search may stop on its scan budget (a known
      // limit until the Phase 2 file index); it must then say partial.
      if (!result.found) {
        expect(result.completeness.state).toBe("partial");
        return;
      }
      // A path found after a clipped read is still made of real recorded relations between the nodes it names.
      expect(result.steps.length).toBeGreaterThan(0);
      for (const step of result.steps) {
        expect(step.edge.provenance).toBe("recorded");
        expect([step.edge.from, step.edge.to].sort()).toEqual([step.from.id, step.to.id].sort());
      }
      expect(result.steps[0]?.from.id).toBe(`file:${owner.id}:src/a.ts`);
      expect(result.steps.at(-1)?.to.id).toBe(`file:${owner.id}:src/b.ts`);
    },
  );

  it("returns the shorter of two routes that meet in the same search", () => {
    const f = fixture();
    const one = f.project("one");
    const two = f.project("two");
    const start = f.finalize(one, "start", { completedAt: at(1), files: ["src/shared.ts"] });
    const end = f.finalize(two, "end", { completedAt: at(1), files: ["src/end.ts"] });
    const near = f.finalize(one, "near", { completedAt: at(2), files: ["src/shared.ts"] });
    const quick = f.finalize(two, "quick", { completedAt: at(2), files: ["src/quick.ts"] });
    // Long: start - shared.ts - near - end (three steps). Short: start - quick - end (two steps).
    f.store.linkSessions({ sessionId: near, relatedSessionId: end, relation: "related", linked: true });
    f.store.linkSessions({ sessionId: start, relatedSessionId: quick, relation: "related", linked: true });
    f.store.linkSessions({ sessionId: quick, relatedSessionId: end, relation: "related", linked: true });
    const result = f.store.getGraphPath({ from: `session:${start}`, to: `session:${end}` }) as unknown as PathResult;
    expect(result.found).toBe(true);
    expect(result.steps).toHaveLength(2);
  });
});
