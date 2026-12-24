import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  GraphPathSearch,
  type PathSearchBudget,
  type PathSearchScope,
} from "../../packages/storage/src/graph-path-search.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { at, copyRows, type Fixture, fixture } from "../helpers/repro-fixture.js";

type PathResult = {
  found: boolean;
  steps: Array<{ from: { id: string }; to: { id: string }; edge: { from: string; to: string } }>;
  reason?: string;
  completeness: { state: string; unresumable?: unknown; alsoUnresumable?: unknown };
};

const UNBOUNDED: PathSearchBudget = {
  maxEdges: Number.POSITIVE_INFINITY,
  maxScannedSessions: Number.POSITIVE_INFINITY,
};

/** The search with an injected budget, under the store's own project policy. */
function searchWith(
  f: Fixture,
  budget: Partial<PathSearchBudget>,
  query: { from: string; to: string; projectId?: string },
): PathResult {
  const scope = (f.store as unknown as { graphBuilder: { dependencies: PathSearchScope } }).graphBuilder.dependencies;
  return new GraphPathSearch(f.db, scope, { ...UNBOUNDED, ...budget }).run(query) as unknown as PathResult;
}

/** `count` links from `from` to new voided Sessions of its project, inserted as rows (the F2 reproduction's shape). */
function deadLinks(f: Fixture, from: string, count: number, prefix: string) {
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(from) as Record<string, unknown>;
  const addSession = copyRows(f.db, "sessions", template);
  const link = f.db.prepare(
    `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
     VALUES (?, ?, ?, 'related', 'web', ?)`,
  );
  f.db.exec("BEGIN");
  for (let index = 0; index < count; index += 1) {
    const id = `${prefix}-${String(index).padStart(5, "0")}`;
    addSession({ id, idempotency_key: id, external_session_id: null, voided_at: at(9), changed_files_json: "[]" });
    link.run(`${id}-link`, from, id, at(9, index % 24));
  }
  f.db.exec("COMMIT");
}

/**
 * The recorded-relation graph built straight from the tables in a few lines, the reference the search must agree with:
 * tracked projects in scope, their live Sessions, the files those changed, active Knowledge under its live Session or
 * else its project, live Evidence, and live links between live Sessions.
 */
function referenceGraph(db: DatabaseSync, scopeProjectId?: string): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  const node = (id: string) => graph.get(id) ?? graph.set(id, new Set()).get(id)!;
  const relate = (a: string, b: string) => {
    node(a).add(b);
    node(b).add(a);
  };
  const tracked = new Set(
    (db.prepare("SELECT id FROM projects WHERE status = 'tracked'").all() as Array<{ id: string }>)
      .map((row) => row.id)
      .filter((id) => scopeProjectId === undefined || id === scopeProjectId),
  );
  for (const project of tracked) node(`project:${project}`);
  const live = new Map<string, string>();
  for (const row of db
    .prepare("SELECT id, project_id, changed_files_json FROM sessions WHERE voided_at IS NULL")
    .all() as Array<{ id: string; project_id: string; changed_files_json: string }>) {
    if (!tracked.has(row.project_id)) continue;
    live.set(row.id, row.project_id);
    relate(`project:${row.project_id}`, `session:${row.id}`);
    for (const file of JSON.parse(row.changed_files_json) as string[]) {
      relate(`session:${row.id}`, `file:${row.project_id}:${file}`);
    }
  }
  for (const row of db
    .prepare("SELECT session_id, related_session_id FROM session_links WHERE removed_at IS NULL")
    .all() as Array<{ session_id: string; related_session_id: string }>) {
    if (live.has(row.session_id) && live.has(row.related_session_id)) {
      relate(`session:${row.session_id}`, `session:${row.related_session_id}`);
    }
  }
  for (const row of db
    .prepare("SELECT id, project_id, session_id FROM knowledge WHERE status = 'active'")
    .all() as Array<{ id: string; project_id: string; session_id: string | null }>) {
    if (!tracked.has(row.project_id)) continue;
    const parent =
      row.session_id && live.has(row.session_id) ? `session:${row.session_id}` : `project:${row.project_id}`;
    relate(parent, `knowledge:${row.id}`);
  }
  for (const row of db.prepare("SELECT id, session_id FROM evidence WHERE voided_at IS NULL").all() as Array<{
    id: string;
    session_id: string;
  }>) {
    if (live.has(row.session_id)) relate(`session:${row.session_id}`, `evidence:${row.id}`);
  }
  return graph;
}

/** Unbounded breadth-first distance in the reference graph; undefined when there is no path. */
function distance(graph: Map<string, Set<string>>, from: string, to: string): number | undefined {
  const depth = new Map([[from, 0]]);
  for (const queue = [from]; queue.length > 0;) {
    const current = queue.shift()!;
    if (current === to) return depth.get(current);
    for (const next of graph.get(current) ?? []) {
      if (depth.has(next)) continue;
      depth.set(next, depth.get(current)! + 1);
      queue.push(next);
    }
  }
  return undefined;
}

/** Every step is a relation of the reference graph, and the steps chain from `from` to `to`. */
function expectValidPath(graph: Map<string, Set<string>>, result: PathResult, from: string, to: string) {
  let at = from;
  for (const step of result.steps) {
    expect(step.from.id).toBe(at);
    expect(graph.get(step.from.id)?.has(step.to.id)).toBe(true);
    expect([step.edge.from, step.edge.to].sort()).toEqual([step.from.id, step.to.id].sort());
    at = step.to.id;
  }
  expect(at).toBe(to);
}

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * A seeded random world: up to 12 Sessions over three projects (the third later paused), shared files, links (some
 * removed), Knowledge on Sessions and on a project, Evidence, and voided Sessions. Returns queries over its nodes and a
 * few ids that are not nodes.
 */
function randomWorld(seed: number) {
  const random = mulberry32(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const f = fixture();
  const projects = [f.project(`w${seed}-a`), f.project(`w${seed}-b`), f.project(`w${seed}-c`)];
  const sessions: Array<{ id: string; owner: { id: string; root: string } }> = [];
  const count = 2 + Math.floor(random() * 11);
  for (let index = 0; index < count; index += 1) {
    const owner = pick(projects);
    const files = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"].filter(() => random() < 0.3);
    sessions.push({ id: f.finalize(owner, `w${seed}-${index}`, { completedAt: at(1, index), files }), owner });
  }
  for (let index = Math.floor(random() * count * 1.5); index > 0; index -= 1) {
    const [a, b] = [pick(sessions), pick(sessions)];
    if (a.id === b.id) continue;
    f.store.linkSessions({ sessionId: a.id, relatedSessionId: b.id, relation: "related", linked: true });
    if (random() < 0.25) {
      f.store.linkSessions({ sessionId: a.id, relatedSessionId: b.id, relation: "related", linked: false });
    }
  }
  for (const [index, session] of sessions.entries()) {
    if (random() < 0.3) {
      f.store.recordKnowledge({
        projectRoot: session.owner.root,
        idempotencyKey: `w${seed}-k-${index}`,
        kind: "pattern",
        title: `Pattern ${index}`,
        body: "Body.",
        sessionId: session.id,
      });
    }
    if (random() < 0.3) f.store.attachEvidence({ sessionId: session.id, kind: "test", reference: "pnpm test" });
  }
  if (random() < 0.5) {
    const owner = pick(projects);
    f.store.recordKnowledge({
      projectRoot: owner.root,
      idempotencyKey: `w${seed}-k-project`,
      kind: "gotcha",
      title: "Project rule",
      body: "Body.",
    });
  }
  for (const session of sessions) {
    if (random() < 0.2) f.store.setSessionVoid({ sessionId: session.id, voided: true, reason: "test" });
  }
  f.store.updateProject(projects[2]!.id, { status: "paused" });
  const nodes = [...referenceGraph(f.db).keys(), ...sessions.map((session) => `session:${session.id}`), "session:nope"];
  const queries = Array.from({ length: 8 }, () => ({
    from: pick(nodes),
    to: pick(nodes),
    projectId: random() < 0.3 ? projects[0]!.id : undefined,
  }));
  return { f, queries };
}

/**
 * A seeded sparse, long world (review of F2, S1): Sessions each in a project of their own and changing no files, so no
 * project or file shortens a path; links form a chain with a few chords, and some Sessions are voided. Shortest paths
 * run to many steps, so meetings happen deep in both searches, where a wrong proof rule shows.
 */
function sparseWorld(seed: number) {
  const random = mulberry32(seed * 7_919);
  const f = fixture();
  const count = 8 + Math.floor(random() * 10);
  const sessions = Array.from({ length: count }, (_, index) =>
    f.finalize(f.project(`s${seed}-${index}`), `s${seed}-${index}`, { completedAt: at(1, index), files: [] }),
  );
  const order = [...sessions].sort(() => random() - 0.5);
  for (let index = 1; index < order.length; index += 1) {
    f.store.linkSessions({
      sessionId: order[index - 1]!,
      relatedSessionId: order[index]!,
      relation: "related",
      linked: true,
    });
  }
  for (let chords = Math.floor(random() * 3); chords > 0; chords -= 1) {
    const [a, b] = [order[Math.floor(random() * count)]!, order[Math.floor(random() * count)]!];
    if (a !== b) f.store.linkSessions({ sessionId: a, relatedSessionId: b, relation: "related", linked: true });
  }
  for (const session of sessions) {
    if (random() < 0.1) f.store.setSessionVoid({ sessionId: session, voided: true, reason: "test" });
  }
  const queries = Array.from({ length: 8 }, () => ({
    from: `session:${order[Math.floor(random() * count)]!}`,
    to: `session:${order[Math.floor(random() * count)]!}`,
    projectId: undefined,
  }));
  return { f, queries };
}

const SEEDS = Array.from({ length: 30 }, (_, index) => index + 1);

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
    // The candidate meter made the cut, so the answer reports it: candidates read against maxEdges (review F2, M2).
    expect(result.completeness).toEqual({
      state: "partial",
      reason: "work_budget",
      unresumable: { window: "graph.pathSearch", examined: 1_000, limit: 1_000 },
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
    expect(result.completeness).toMatchObject({ state: "partial", unresumable: { window: "graph.pathDerived" } });
  });

  it("marks a path found on a cut graph as not proven shortest", () => {
    const f = fixture();
    const owner = f.project("cut");
    // The shortest path, src/a.ts - oldest - src/b.ts, runs through a Session older than the derived graph's window.
    f.finalize(owner, "oldest", { completedAt: at(1), files: ["src/a.ts", "src/b.ts"] });
    for (let index = 0; index < 205; index += 1) {
      f.finalize(owner, `filler-${index}`, { completedAt: at(2, index), files: [`src/filler-${index % 7}.ts`] });
    }
    f.finalize(owner, "new-a", { completedAt: at(8), files: ["src/a.ts"] });
    f.finalize(owner, "new-b", { completedAt: at(9), files: ["src/b.ts"] });
    const search = (includeDerived?: boolean): PathResult =>
      f.store.getGraphPath({
        projectId: owner.id,
        from: `file:${owner.id}:src/a.ts`,
        to: `file:${owner.id}:src/b.ts`,
        includeDerived,
      }) as unknown as PathResult;
    expect(search().steps).toHaveLength(2);
    const cut = search(true);
    expect(cut.found).toBe(true);
    expect(cut.steps).toHaveLength(4);
    expect(cut.completeness).toMatchObject({ state: "partial", unresumable: { window: "graph.pathDerived" } });
    expect(cut.reason).toContain("可能有更短的路徑");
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

  describe("acceptance (F2)", () => {
    it.each(SEEDS)("agrees with an unbounded breadth-first search on random world %i", (seed) => {
      // Not F2 evidence: this also passes on the search before F2 (review F2, S2); it guards behaviour that was right.
      const { f, queries } = randomWorld(seed);
      for (const query of queries) {
        const graph = referenceGraph(f.db, query.projectId);
        const result = searchWith(f, {}, query);
        expect(result.completeness).toEqual({ state: "complete" });
        const expected =
          graph.has(query.from) && graph.has(query.to) ? distance(graph, query.from, query.to) : undefined;
        expect(result.found).toBe(expected !== undefined);
        if (expected === undefined) continue;
        expect(result.steps).toHaveLength(expected);
        expectValidPath(graph, result, query.from, query.to);
      }
    });

    it.each(SEEDS)("agrees with an unbounded breadth-first search on sparse long world %i", (seed) => {
      const { f, queries } = sparseWorld(seed);
      for (const query of queries) {
        const graph = referenceGraph(f.db);
        const result = searchWith(f, {}, query);
        expect(result.completeness).toEqual({ state: "complete" });
        const expected =
          graph.has(query.from) && graph.has(query.to) ? distance(graph, query.from, query.to) : undefined;
        expect(result.found).toBe(expected !== undefined);
        if (expected === undefined) continue;
        expect(result.steps).toHaveLength(expected);
        expectValidPath(graph, result, query.from, query.to);
      }
    });

    // One case per world, each within the default timeout; the outcome counts are summed over every world.
    const budgetWorlds = SEEDS.flatMap((seed) => [
      ["random", seed, randomWorld] as const,
      ["sparse", seed, sparseWorld] as const,
    ]);
    const seen = { worlds: 0, complete: 0, partialPath: 0, partialNone: 0 };

    it.each(budgetWorlds)(
      "under small budgets is complete and equal to the reference, or partial and never wrong (%s world %i)",
      (_shape, seed, world) => {
        const { f, queries } = world(seed);
        for (const query of queries) {
          const graph = referenceGraph(f.db, query.projectId);
          const expected =
            graph.has(query.from) && graph.has(query.to) ? distance(graph, query.from, query.to) : undefined;
          for (const maxEdges of [1, 2, 3, 5, 8, 13, 21]) {
            for (const maxScannedSessions of [0, 3, 100]) {
              const result = searchWith(f, { maxEdges, maxScannedSessions }, query);
              if (result.completeness.state === "complete") {
                seen.complete += 1;
                expect(result.found).toBe(expected !== undefined);
                if (expected !== undefined) expect(result.steps).toHaveLength(expected);
              } else if (result.found) {
                seen.partialPath += 1;
                expect(result.steps.length).toBeGreaterThanOrEqual(expected!);
              } else {
                seen.partialNone += 1;
              }
              if (result.found) expectValidPath(graph, result, query.from, query.to);
            }
          }
        }
        seen.worlds += 1;
      },
    );

    // Both common outcomes occur, so the checks above are not vacuous. A partial answer with a path needs one side cut
    // by the scan budget in mid-level and the other cut by the meter after meeting it; these worlds rarely build that,
    // so the meeting-order cases below cover it. Runs only when every world above ran.
    it("under small budgets reaches both the complete and the partial outcome across the worlds", (context) => {
      if (seen.worlds !== budgetWorlds.length) context.skip();
      expect(seen.complete).toBeGreaterThan(0);
      expect(seen.partialNone).toBeGreaterThan(0);
    });

    /**
     * Forward x0: files f1, f2, a link to b. Backward z0: a link to w, and its project of ten Sessions, so the forward
     * side (weight 5) expands level 1 first. It expands f1, which adds a (depth 2), and is cut by the scan budget at f2:
     * its closed radius stays 1 while it holds a at depth 2. The backward side then expands w, whose links read a first
     * (a path of 4, not proven: 4 > 1 + 1 + 1) and b second (a path of 3, proven). The first meeting of the level is one
     * step too long (review F2, S1).
     */
    function meetingOrderWorld() {
      const f = fixture();
      const [px, pz, pb] = [f.project("px"), f.project("pz"), f.project("pb")];
      const x0 = f.finalize(px, "x0", { completedAt: at(1), files: ["src/f1.ts", "src/f2.ts"] });
      const a = f.finalize(px, "a", { completedAt: at(2), files: ["src/f1.ts"] });
      const b = f.finalize(pb, "b", { completedAt: at(1), files: [] });
      const z0 = f.finalize(pz, "z0", { completedAt: at(1), files: [] });
      const w = f.finalize(pz, "w", { completedAt: at(2), files: [] });
      for (let index = 0; index < 8; index += 1)
        f.finalize(pz, `pz-${index}`, { completedAt: at(3, index), files: [] });
      f.store.linkSessions({ sessionId: x0, relatedSessionId: b, relation: "related", linked: true });
      f.store.linkSessions({ sessionId: z0, relatedSessionId: w, relation: "related", linked: true });
      f.store.linkSessions({ sessionId: w, relatedSessionId: a, relation: "related", linked: true });
      f.store.linkSessions({ sessionId: w, relatedSessionId: b, relation: "related", linked: true });
      return { f, ids: { a, b, w, z0 }, query: { from: `session:${x0}`, to: `session:${z0}` } };
    }

    it("returns the shorter of two meetings found in one level when the other side was cut mid-level (F2 S1)", () => {
      const { f, ids, query } = meetingOrderWorld();
      const result = searchWith(f, { maxScannedSessions: 2 }, query);
      expect(result.completeness).toEqual({ state: "complete" });
      expect(result.steps.map((step) => step.to.id)).toEqual([
        `session:${ids.b}`,
        `session:${ids.w}`,
        `session:${ids.z0}`,
      ]);
    });

    it("is partial with the real longer path when the meter ends between the two meetings (F2 S1)", () => {
      const { f, query } = meetingOrderWorld();
      const results = Array.from({ length: 40 }, (_, budget) =>
        searchWith(f, { maxEdges: budget + 1, maxScannedSessions: 2 }, query),
      );
      for (const result of results) {
        if (result.completeness.state === "complete") expect(result.steps).toHaveLength(3);
        else if (result.found) expect(result.steps.length).toBeGreaterThanOrEqual(3);
      }
      // Some budget reads w's link to a and not the one to b: the first meeting is a real path, and not proven shortest.
      const unproven = results.filter((result) => result.found && result.completeness.state === "partial");
      expect(unproven.length).toBeGreaterThan(0);
      for (const result of unproven) {
        expect(result.steps).toHaveLength(4);
        expect(result.reason).toContain("可能有更短的路徑");
      }
      expect(results.at(-1)!.completeness).toEqual({ state: "complete" });
    });

    it("finds the 2-step path behind 600 links to voided Sessions, and is partial when the budget is below them", () => {
      const f = fixture();
      const [p1, p2, p3] = [f.project("p1"), f.project("p2"), f.project("p3")];
      const start = f.finalize(p1, "S", { completedAt: at(1), files: [] });
      const target = f.finalize(p2, "T", { completedAt: at(3), files: [] });
      const middle = f.finalize(p3, "M", { completedAt: at(4), files: [] });
      deadLinks(f, start, 600, "dead");
      f.store.linkSessions({ sessionId: middle, relatedSessionId: start, relation: "related", linked: true });
      f.store.linkSessions({ sessionId: middle, relatedSessionId: target, relation: "related", linked: true });
      const query = { from: `session:${start}`, to: `session:${target}` };
      const result = f.store.getGraphPath(query) as unknown as PathResult;
      expect(result.found).toBe(true);
      expect(result.steps).toHaveLength(2);
      expect(result.completeness).toEqual({ state: "complete" });
      expect(searchWith(f, { maxEdges: 600 }, query).completeness).toMatchObject({ state: "partial" });
    });

    it("does not follow a link into another project under a project scope, and still proves the answer", () => {
      // Not F2 evidence: this also passes on the search before F2 (review F2, S2); it guards behaviour that was right.
      const f = fixture();
      const [home, away] = [f.project("home"), f.project("away")];
      const a = f.finalize(home, "a", { completedAt: at(1), files: ["src/shared.ts"] });
      const b = f.finalize(home, "b", { completedAt: at(2), files: ["src/shared.ts"] });
      const bridge = f.finalize(away, "bridge", { completedAt: at(1), files: [] });
      f.store.linkSessions({ sessionId: a, relatedSessionId: bridge, relation: "related", linked: true });
      f.store.linkSessions({ sessionId: bridge, relatedSessionId: b, relation: "related", linked: true });
      const lone = f.finalize(away, "lone", { completedAt: at(3), files: [] });
      const scoped = f.store.getGraphPath({
        projectId: home.id,
        from: `session:${a}`,
        to: `session:${b}`,
      }) as unknown as PathResult;
      expect(scoped.completeness).toEqual({ state: "complete" });
      expect(scoped.steps).toHaveLength(2);
      expect(scoped.steps.flatMap((step) => [step.from.id, step.to.id])).not.toContain(`session:${bridge}`);
      // Unscoped, the link is a relation: a reaches the other project's Session in one step.
      const unscoped = f.store.getGraphPath({ from: `session:${a}`, to: `session:${bridge}` }) as unknown as PathResult;
      expect(unscoped.steps).toHaveLength(1);
      expect(f.store.getGraphPath({ from: `session:${lone}`, to: `session:${a}` })).toMatchObject({
        found: true,
        completeness: { state: "complete" },
      });
    });

    it("reads at most maxEdges candidates at a hub of 5,000 live neighbours, and no more as the hub grows", () => {
      // Not F2 evidence: this also passes on the search before F2 (review F2, S2); it guards behaviour that was right.
      const rowsAt = (neighbours: number) => {
        const f = fixture();
        const [busy, quiet] = [f.project("busy"), f.project("quiet")];
        const hub = f.finalize(busy, "hub", { completedAt: at(1), files: [] });
        const lone = f.finalize(quiet, "lone", { completedAt: at(1), files: [] });
        deadLinks(f, hub, neighbours, "near");
        f.db.prepare("UPDATE sessions SET voided_at = NULL WHERE id LIKE 'near-%'").run();
        const read = withReadProbe(f.db, () => f.store.getGraphPath({ from: `session:${hub}`, to: `session:${lone}` }));
        expect(read.value).toMatchObject({ found: false, completeness: { state: "partial", reason: "work_budget" } });
        const byKind = { links: 0, other: 0 };
        for (const [sql, totals] of read.totals.bySql) {
          if (/FROM session_links l/.test(sql)) byKind.links += totals.rows;
          else byKind.other += totals.rows;
        }
        return byKind;
      };
      const [small, large] = [rowsAt(2_000), rowsAt(5_000)];
      // The link reader stops one row after the meter: 1,000 candidates decided and one read to tell there are more.
      expect(large.links).toBeLessThanOrEqual(1_001);
      expect(large).toEqual(small);
    });

    it("completes with the exact candidate budget its proof needs and is partial with one less", () => {
      const { f, relay } = relayFixture(12);
      void relay;
      const query = (() => {
        const ends = f.db
          .prepare("SELECT id FROM sessions WHERE idempotency_key IN ('end-a', 'end-b') ORDER BY idempotency_key")
          .all() as Array<{ id: string }>;
        return { from: `session:${ends[0]!.id}`, to: `session:${ends[1]!.id}` };
      })();
      const states = Array.from({ length: 80 }, (_, budget) => searchWith(f, { maxEdges: budget + 1 }, query));
      const exact = states.findIndex((result) => result.completeness.state === "complete");
      expect(exact).toBeGreaterThan(0);
      expect(states[exact - 1]!.completeness.state).toBe("partial");
      for (const result of states.slice(exact)) {
        expect(result.completeness).toEqual({ state: "complete" });
        expect(result.steps).toHaveLength(2);
      }
    });

    it("answers a complete no-path when one side runs out while the other was cut", () => {
      const f = fixture();
      const [big, lone] = [f.project("big"), f.project("lone")];
      for (let index = 0; index < 30; index += 1) {
        f.finalize(big, `big-${index}`, { completedAt: at(1, index), files: ["src/hot.ts"] });
      }
      f.finalize(big, "cold", { completedAt: at(2), files: ["src/cold.ts"] });
      const isolated = f.finalize(lone, "iso", { completedAt: at(1), files: ["src/only.ts"] });
      const hot = `file:${big.id}:src/hot.ts`;
      // The file side scans 31 Sessions, over the scan budget of 10, so it is cut before it reads anything.
      const result = searchWith(f, { maxScannedSessions: 10 }, { from: hot, to: `session:${isolated}` });
      expect(result.found).toBe(false);
      expect(result.completeness).toEqual({ state: "complete" });
      // Against another file of the same project both sides are cut, and the same budget gives a partial answer.
      const cut = searchWith(f, { maxScannedSessions: 10 }, { from: hot, to: `file:${big.id}:src/cold.ts` });
      // Both sides were cut by the scan budget before reading a candidate: the answer reports that budget, not the meter.
      expect(cut).toMatchObject({ found: false });
      expect(cut.completeness).toEqual({
        state: "partial",
        reason: "work_budget",
        unresumable: { window: "graph.pathSearch.scan", examined: 0, limit: 10 },
      });
    });

    it("reports both budgets when the meter cut one side and the scan budget the other (review F2, M2)", () => {
      const f = fixture();
      const [big, lone] = [f.project("big"), f.project("lone")];
      for (let index = 0; index < 30; index += 1) {
        f.finalize(big, `big-${index}`, { completedAt: at(1, index), files: ["src/hot.ts"] });
      }
      const hub = f.finalize(lone, "hub", { completedAt: at(1), files: [] });
      deadLinks(f, hub, 50, "dead");
      const result = searchWith(
        f,
        { maxEdges: 20, maxScannedSessions: 10 },
        { from: `file:${big.id}:src/hot.ts`, to: `session:${hub}` },
      );
      expect(result.found).toBe(false);
      expect(result.completeness).toEqual({
        state: "partial",
        reason: "work_budget",
        unresumable: { window: "graph.pathSearch", examined: 20, limit: 20 },
        alsoUnresumable: [{ window: "graph.pathSearch.scan", examined: 0, limit: 10 }],
      });
    });

    it("reads no changed files for a neighbour it does not expand", () => {
      const filesRead = (neighbours: number) => {
        const f = fixture();
        const owner = f.project("probe");
        const a = f.finalize(owner, "a", { completedAt: at(1), files: ["src/a.ts"] });
        const b = f.finalize(owner, "b", { completedAt: at(2), files: ["src/b.ts"] });
        for (let index = 0; index < neighbours; index += 1) {
          const other = f.finalize(owner, `n-${index}`, { completedAt: at(3, index), files: [`src/n-${index}.ts`] });
          f.store.linkSessions({ sessionId: a, relatedSessionId: other, relation: "related", linked: true });
        }
        f.store.linkSessions({ sessionId: a, relatedSessionId: b, relation: "related", linked: true });
        const read = withReadProbe(f.db, () => f.store.getGraphPath({ from: `session:${a}`, to: `session:${b}` }));
        expect(read.value).toMatchObject({ found: true, completeness: { state: "complete" } });
        return [...read.totals.bySql]
          .filter(([sql]) => /changed_files_json/.test(sql))
          .reduce((sum, [, totals]) => sum + totals.rows, 0);
      };
      expect(filesRead(20)).toBe(filesRead(1));
    });

    it("shares one candidate meter across the whole search", () => {
      // Not F2 evidence: this also passes on the search before F2 (review F2, S2); it guards behaviour that was right.
      const f = fixture();
      const [left, right] = [f.project("left"), f.project("right")];
      const a = f.finalize(left, "a", { completedAt: at(1), files: [] });
      const b = f.finalize(right, "b", { completedAt: at(1), files: [] });
      // A second Session on each side keeps either side from running out of nodes before the meter does.
      f.finalize(left, "a2", { completedAt: at(2), files: [] });
      f.finalize(right, "b2", { completedAt: at(2), files: [] });
      deadLinks(f, a, 600, "dead-a");
      deadLinks(f, b, 600, "dead-b");
      const read = withReadProbe(f.db, () =>
        searchWith(f, { maxEdges: 1_000 }, { from: `session:${a}`, to: `session:${b}` }),
      );
      expect(read.value.completeness.state).toBe("partial");
      const linkRows = [...read.totals.bySql]
        .filter(([sql]) => /FROM session_links l/.test(sql))
        .reduce((sum, [, totals]) => sum + totals.rows, 0);
      // Each end has 600 links: separate meters would read all 1,200. One meter of 1,000 candidates reads the first end
      // whole and stops inside the second, one row after the meter runs out at most.
      expect(linkRows).toBeGreaterThan(600);
      expect(linkRows).toBeLessThanOrEqual(1_001);
    });
  });
});

it("walks every co-change edge of the page, not only the 300 a drawn graph shows", () => {
  const f = fixture();
  const project = f.project("p");
  // Two groups of 20 files, each changed together three times: 380 pairs.
  const group = (name: string) =>
    Array.from({ length: 20 }, (_, index) => `src/${name}${String(index).padStart(2, "0")}.ts`);
  for (const [index, name] of ["a", "a", "a", "z", "z", "z"].entries())
    f.finalize(project, `k${index}`, { completedAt: at(1 + index), files: group(name) });
  const path = f.store.getGraphPath({
    projectId: project.id,
    from: `file:${project.id}:src/z18.ts`,
    to: `file:${project.id}:src/z19.ts`,
    includeDerived: true,
  }) as unknown as PathResult;
  expect(path.steps).toHaveLength(1);
  expect(path.completeness.state).toBe("complete");
  const graph = f.store.getGraph({ projectId: project.id, includeDerived: true }) as unknown as {
    edges: Array<{ provenance: string }>;
  };
  expect(graph.edges.filter((edge) => edge.provenance === "derived")).toHaveLength(300);
});
