import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { GraphPathQuery, GraphPathResult, GraphResult } from "../../packages/core/src/index.js";
import {
  GraphPathSearch,
  type PathSearchBudget,
  type PathSearchScope,
} from "../../packages/storage/src/graph-path-search.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { at, copyRows, type Fixture, fixture } from "../helpers/repro-fixture.js";
import { settle, slice } from "../helpers/session-paths-world.js";
import { whileWriteLocked } from "../helpers/write-lock.js";

type PathResult = {
  found: boolean;
  steps: Array<{ from: { id: string }; to: { id: string }; edge: { from: string; to: string }; reason: string }>;
  reason?: string;
  completeness: { state: string; unresumable?: unknown; alsoUnresumable?: unknown };
};

const UNBOUNDED: PathSearchBudget = { maxEdges: Number.MAX_SAFE_INTEGER - 1 };

/** The search with an injected budget, under the store's own project policy. */
function searchWith(
  f: Fixture,
  budget: Partial<PathSearchBudget>,
  query: { from: string; to: string; projectId?: string; includeDerived?: boolean },
): PathResult {
  const scope = (f.store as unknown as { graphBuilder: { dependencies: PathSearchScope } }).graphBuilder.dependencies;
  settle(f.db, SESSION_PATHS);
  return runReadTransaction(f.db, () =>
    new GraphPathSearch(f.db, scope, { ...UNBOUNDED, ...budget }).run(query),
  ) as unknown as PathResult;
}

/** The store's answer once the path index holds every Session, as the sweep of a running process leaves it. */
function ask(f: Fixture, query: GraphPathQuery): GraphPathResult {
  if (!f.db.isTransaction) settle(f.db, SESSION_PATHS);
  return f.store.getGraphPath(query);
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
 * `count` Sessions of a project that list `files`: one of the first day through the product, the others copied from it
 * as rows of `day`.
 */
function manySessions(
  f: Fixture,
  owner: { id: string; root: string },
  key: string,
  count: number,
  files: string[],
  day = 2,
) {
  const first = f.finalize(owner, key, { completedAt: at(1), files });
  const add = copyRows(f.db, "sessions", f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(first) as never);
  f.db.exec("BEGIN");
  for (let index = 1; index < count; index += 1) {
    const id = `${key}-${String(index).padStart(5, "0")}`;
    add({ id, idempotency_key: id, external_session_id: null, completed_at: at(day) });
  }
  f.db.exec("COMMIT");
  return first;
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
    f.store.linkSessions({ sessionId: a.id, relatedSessionId: b.id, relation: "related", linked: true }, "agent");
    if (random() < 0.25) {
      f.store.linkSessions({ sessionId: a.id, relatedSessionId: b.id, relation: "related", linked: false }, "agent");
    }
  }
  for (const [index, session] of sessions.entries()) {
    if (random() < 0.3) {
      f.store.recordKnowledge(
        {
          projectRoot: session.owner.root,
          idempotencyKey: `w${seed}-k-${index}`,
          kind: "pattern",
          title: `Pattern ${index}`,
          body: "Body.",
          sessionId: session.id,
        },
        "agent",
      );
    }
    if (random() < 0.3) f.store.attachEvidence({ sessionId: session.id, kind: "test", reference: "pnpm test" });
  }
  if (random() < 0.5) {
    const owner = pick(projects);
    f.store.recordKnowledge(
      {
        projectRoot: owner.root,
        idempotencyKey: `w${seed}-k-project`,
        kind: "gotcha",
        title: "Project rule",
        body: "Body.",
      },
      "agent",
    );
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
    f.store.linkSessions(
      {
        sessionId: order[index - 1]!,
        relatedSessionId: order[index]!,
        relation: "related",
        linked: true,
      },
      "agent",
    );
  }
  for (let chords = Math.floor(random() * 3); chords > 0; chords -= 1) {
    const [a, b] = [order[Math.floor(random() * count)]!, order[Math.floor(random() * count)]!];
    if (a !== b)
      f.store.linkSessions({ sessionId: a, relatedSessionId: b, relation: "related", linked: true }, "agent");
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
  f.store.linkSessions({ sessionId: from, relatedSessionId: relay, relation: "related", linked: true }, "agent");
  f.store.linkSessions({ sessionId: to, relatedSessionId: relay, relation: "related", linked: true }, "agent");
  const search = (includeDerived?: boolean): PathResult =>
    ask(f, { from: `session:${from}`, to: `session:${to}`, includeDerived }) as unknown as PathResult;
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
    const result = ask(f, { from: `session:${start}`, to: `session:${far}` }) as unknown as PathResult;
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
    const result = ask(f, { from: `session:${left}`, to: `session:${right}` }) as unknown as PathResult;
    expect(result.found).toBe(false);
    expect(result.completeness).toEqual({ state: "complete" });
  });

  it("reports a node that is not in scope as complete", () => {
    const { search, f } = relayFixture(3);
    const result = ask(f, { from: "session:nope", to: "file:x:y" }) as unknown as PathResult;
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
    const knowledge = f.store.recordKnowledge(
      {
        projectRoot: owner.root,
        idempotencyKey: "n-k",
        kind: "pattern",
        title: "Pattern",
        body: "Body.",
        sessionId: session,
      },
      "agent",
    );
    const evidenceNode = (evidence as unknown as { evidence: { id: string } }).evidence.id;
    const knowledgeNode = (knowledge as unknown as { knowledge: { id: string } }).knowledge.id;
    const result = ask(f, {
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
    const toEvidence = ask(f, {
      projectId: owner.id,
      from: `knowledge:${knowledgeNode}`,
      to: `evidence:${evidenceNode}`,
    }) as unknown as PathResult;
    expect(toEvidence.steps).toHaveLength(2);
    for (const step of toEvidence.steps) expect(step.to).toEqual(byId.get(step.to.id));
  });

  it("finds a derived mode's path through a relay older than any page of the graph", () => {
    const { search } = relayFixture(205);
    expect(search(true)).toEqual(search());
    expect(search(true)).toMatchObject({ found: true, completeness: { state: "complete" } });
  });

  /** Files a and b changed together by `narrow` Sessions of two files and `wide` of 21, among 300 other Sessions. */
  function coChanged(narrow: number, wide: number) {
    const f = fixture();
    const owner = f.project("co");
    const pair = ["src/a.ts", "src/b.ts"];
    for (let index = 0; index < narrow; index += 1)
      f.finalize(owner, `narrow-${index}`, { completedAt: at(1, index), files: pair });
    for (let index = 0; index < wide; index += 1) {
      const files = [...pair, ...Array.from({ length: 19 }, (_, file) => `src/wide-${file}.ts`)];
      f.finalize(owner, `wide-${index}`, { completedAt: at(2, index), files });
    }
    for (let index = 0; index < 300; index += 1)
      f.finalize(owner, `other-${index}`, { completedAt: at(3, index), files: [`src/other-${index}.ts`] });
    const [from, to] = pair.map((file) => `file:${owner.id}:${file}`) as [string, string];
    return { f, query: { projectId: owner.id, from, to } };
  }

  it("relates two files that three Sessions of few files changed, whatever has happened since", () => {
    const { f, query } = coChanged(3, 2);
    for (const ends of [query, { ...query, from: query.to, to: query.from }]) {
      const derived = ask(f, { ...ends, includeDerived: true });
      expect(derived).toMatchObject({ found: true, completeness: { state: "complete" } });
      expect((derived as unknown as PathResult).steps).toMatchObject([
        {
          edge: {
            id: `co-changed:${query.from}:${query.to}`,
            from: query.from,
            to: query.to,
            kind: "co_changed",
            provenance: "derived",
            reason: "3 筆 Session 同時修改了這兩個檔案",
          },
        },
      ]);
      expect(ask(f, ends)).toMatchObject({ steps: [{}, {}], completeness: { state: "complete" } });
    }
  });

  it("does not derive a relation from two Sessions, or from Sessions of more than 20 files", () => {
    const { f, query } = coChanged(2, 5);
    const derived = ask(f, { ...query, includeDerived: true }) as unknown as PathResult;
    expect(derived.completeness).toEqual({ state: "complete" });
    expect(derived.steps).toHaveLength(2);
  });

  describe("a file more Sessions changed than the meter allows", () => {
    const bothWays = (a: string, b: string) => [
      { from: a, to: b },
      { from: b, to: a },
    ];

    it("is found from a file few Sessions changed, whichever end is asked from", () => {
      const f = fixture();
      // Its key is not its name: the index files both spellings of a letter under one key.
      const owner = f.project("hot");
      f.finalize(owner, "both", { completedAt: at(0), files: ["src/Hot.ts", "src/cold.ts"] });
      manySessions(f, owner, "hot", 1_100, ["src/Hot.ts"]);
      for (const ends of bothWays(`file:${owner.id}:src/Hot.ts`, `file:${owner.id}:src/cold.ts`)) {
        settle(f.db, SESSION_PATHS);
        const { value, totals } = withReadProbe(f.db, () => ask(f, ends));
        expect(value).toMatchObject({ found: true, steps: [{}, {}], completeness: { state: "complete" } });
        expect(totals.rows).toBeLessThan(30);
      }
    });

    it("has no path to what is read whole on the other end, whichever end is asked from", () => {
      const f = fixture();
      const [owner, other] = [f.project("hot"), f.project("quiet")];
      manySessions(f, owner, "hot", 1_101, ["src/hot.ts"]);
      const lone = f.finalize(other, "lone", { completedAt: at(1), files: ["src/lone.ts"] });
      for (const ends of bothWays(`file:${owner.id}:src/hot.ts`, `session:${lone}`))
        expect(ask(f, ends)).toMatchObject({ found: false, completeness: { state: "complete" } });
    });

    it("answers no path as soon as the smaller end is read whole, and none yet with one candidate less", () => {
      const f = fixture();
      const [big, lone] = [f.project("big"), f.project("lone")];
      manySessions(f, big, "big", 30, ["src/hot.ts"]);
      const isolated = f.finalize(lone, "iso", { completedAt: at(1), files: ["src/only.ts"] });
      // The Session's file and project, then the Session again from each: four candidates are all there is.
      for (const ends of bothWays(`file:${big.id}:src/hot.ts`, `session:${isolated}`)) {
        expect(searchWith(f, { maxEdges: 4 }, ends)).toMatchObject({
          found: false,
          completeness: { state: "complete" },
        });
        expect(searchWith(f, { maxEdges: 3 }, ends).completeness).toEqual({
          state: "partial",
          reason: "work_budget",
          unresumable: { window: "graph.pathSearch", examined: 3, limit: 3 },
        });
      }
    });

    it("relates two files changed together 1,100 times in one step, and tells every one of the Sessions", () => {
      const f = fixture();
      const owner = f.project("pair");
      manySessions(f, owner, "pair", 1_100, ["src/a.ts", "src/b.ts"]);
      // Neither counts: one lists too many files, the other is voided.
      const wide = Array.from({ length: 19 }, (_, file) => `src/wide-${file}.ts`);
      f.finalize(owner, "wide", { completedAt: at(3), files: ["src/a.ts", "src/b.ts", ...wide] });
      const gone = f.finalize(owner, "gone", { completedAt: at(3), files: ["src/a.ts", "src/b.ts"] });
      f.store.setSessionVoid({ sessionId: gone, voided: true, reason: "test" });
      for (const ends of bothWays(`file:${owner.id}:src/a.ts`, `file:${owner.id}:src/b.ts`)) {
        const answer = ask(f, { ...ends, includeDerived: true });
        const reason = "1100 筆 Session 同時修改了這兩個檔案";
        expect(answer).toMatchObject({
          found: true,
          steps: [{ reason, edge: { kind: "co_changed", reason } }],
          completeness: { state: "complete" },
        });
      }
    });

    it("is read from the smaller end though neither end fits the meter, whichever end is asked from", () => {
      const f = fixture();
      const owner = f.project("both-large");
      // Newest first, only the smaller file reaches the shared Sessions within the meter.
      manySessions(f, owner, "large", 1_100, ["src/large.ts"], 5);
      manySessions(f, owner, "shared", 300, ["src/large.ts", "src/small.ts"], 4);
      manySessions(f, owner, "small", 1_050, ["src/small.ts"], 3);
      for (const ends of bothWays(`file:${owner.id}:src/large.ts`, `file:${owner.id}:src/small.ts`)) {
        const reason = "300 筆 Session 同時修改了這兩個檔案";
        expect(ask(f, { ...ends, includeDerived: true })).toMatchObject({
          found: true,
          steps: [{ reason }],
          completeness: { state: "complete" },
        });
      }
    });

    it("gives both directions one answer at every meter and size, for only the smaller end is read", () => {
      const random = mulberry32(659);
      const outcomes = { found: 0, none: 0 };
      for (let world = 0; world < 20; world += 1) {
        const f = fixture();
        const owner = f.project("sizes");
        const [large, shared, small] = [60, 12, 40].map((most) => 3 + Math.floor(random() * most));
        manySessions(f, owner, "large", large! + small!, ["src/large.ts"], 5);
        manySessions(f, owner, "shared", shared!, ["src/large.ts", "src/small.ts"], 2 + Math.floor(random() * 4));
        manySessions(f, owner, "small", small!, ["src/small.ts"], 3);
        for (let question = 0; question < 10; question += 1) {
          const budget = { maxEdges: 1 + Math.floor(random() * (small! + shared! - 1)) };
          const [there, back] = bothWays(`file:${owner.id}:src/large.ts`, `file:${owner.id}:src/small.ts`).map((ends) =>
            searchWith(f, budget, { ...ends, includeDerived: true }),
          );
          const { steps, ...answer } = there!;
          expect(back).toMatchObject({ ...answer, steps: steps.map(({ reason }) => ({ reason })) });
          outcomes[there!.found ? "found" : "none"] += 1;
        }
      }
      expect(Math.min(...Object.values(outcomes))).toBeGreaterThan(20);
    });

    it("stays within the meter between two files 10,000 Sessions changed, and says what it did not prove", () => {
      const f = fixture();
      const [left, right] = [f.project("left"), f.project("right")];
      manySessions(f, left, "left", 10_000, ["src/hot.ts", "src/b.ts"]);
      manySessions(f, right, "right", 10_000, ["src/hot.ts", "src/b.ts"]);
      for (const includeDerived of [false, true]) {
        const query = { from: `file:${left.id}:src/hot.ts`, to: `file:${right.id}:src/hot.ts`, includeDerived };
        settle(f.db, SESSION_PATHS);
        const { value, totals } = withReadProbe(f.db, () => ask(f, query));
        expect(value).toMatchObject({
          found: false,
          completeness: {
            state: "partial",
            unresumable: { window: "graph.pathSearch", examined: 1_000, limit: 1_000 },
          },
        });
        expect(totals.rows).toBeLessThan(1_100);
      }
    });
  });

  it("never calls a path shortest or missing while the index lacks a Session, and shows no relation that is gone", () => {
    const f = fixture({ onDisk: true });
    const owner = f.project("behind");
    const a = f.finalize(owner, "a", { completedAt: at(1), files: ["src/a.ts", "src/b.ts"] });
    f.finalize(owner, "b", { completedAt: at(2), files: ["src/b.ts"] });
    settle(f.db, SESSION_PATHS);
    const query = { projectId: owner.id, from: `file:${owner.id}:src/a.ts`, to: `file:${owner.id}:src/b.ts` };
    f.db.prepare("UPDATE sessions SET changed_files_json = '[\"src/b.ts\"]' WHERE id = ?").run(a);
    const behind = whileWriteLocked(f.db, () => f.store.getGraphPath(query)) as unknown as PathResult;
    expect(behind).toMatchObject({ found: false, steps: [], completeness: { state: "pending", reason: "behind" } });
    expect(behind.reason).toContain("不能當成兩者沒有關係");
    expect(ask(f, query)).toMatchObject({ found: false, completeness: { state: "complete" } });
  });

  it("says it in the language asked for, and never that a relation not looked at is missing", () => {
    const f = fixture({ onDisk: true });
    const owner = f.project("wording");
    const a = f.finalize(owner, "a", { completedAt: at(1), files: ["src/a.ts"] });
    const other = f.project("other wording");
    f.finalize(other, "b", { completedAt: at(2), files: ["src/b.ts"] });
    settle(f.db, SESSION_PATHS);
    const reasons = (query: GraphPathQuery): Array<string | undefined> =>
      ([undefined, "zh-TW", "en-US"] as const).map(
        (language) => (f.store.getGraphPath({ ...query, language }) as unknown as PathResult).reason,
      );
    const [from, to] = [`file:${owner.id}:src/a.ts`, `file:${other.id}:src/b.ts`];
    const none = "在已記錄的關係中找不到連結這兩個節點的路徑。";
    expect(reasons({ from, to })).toEqual([none, none, "No path joins these two nodes in the recorded relations."]);

    const joined = f.store.getGraphPath({ from: `project:${owner.id}`, to: from, language: "en-US" });
    expect((joined as unknown as PathResult).steps.map((step) => step.reason)).toEqual([
      'Project "Repro wording" contains Session "Session a"',
      'Session "Session a" changed src/a.ts',
    ]);

    f.db.prepare("UPDATE sessions SET changed_files_json = '[\"src/c.ts\"]' WHERE id = ?").run(a);
    const [plain, zh, en] = whileWriteLocked(f.db, () => reasons({ from, to }));
    expect(zh).toBe(plain);
    expect(zh).toContain("檔案索引沒有涵蓋所有紀錄");
    expect(en).toContain("The file index does not cover every record yet.");
    expect(en).not.toMatch(/\p{Script=Han}/u);
  });

  it("finds a file whose name holds half a surrogate pair by the name the graph gives it", () => {
    const f = fixture();
    const owner = f.project("p");
    const [half, whole, alone] = ["src/\ud800.ts", "src/\ufffd.ts", "src/alone-\ud800.ts"];
    const listed = f.finalize(owner, "half", { completedAt: at(1), files: ["src/x.ts"] });
    f.db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run(JSON.stringify([half, alone]), listed);
    const other = f.finalize(owner, "whole", { completedAt: at(2), files: [whole] });
    settle(f.db, SESSION_PATHS);
    const graph = f.store.getGraph({}) as GraphResult;
    const id = (label: string) => graph.nodes.find((node) => node.label === label)!.id;
    const steps = (from: string, to: string) => {
      const answer = ask(f, { from, to }) as unknown as PathResult;
      expect(answer.completeness.state).toBe("complete");
      return answer.steps.length;
    };
    // The index reads both names as U+FFFD: each Session lists one of them only.
    expect([steps(`session:${listed}`, id(half)), steps(`session:${other}`, id(whole))]).toEqual([1, 1]);
    // No file has the name the third is read as, so only its own key finds it.
    expect(steps(`session:${listed}`, id(alone))).toBe(1);
    expect([steps(`session:${listed}`, id(whole)), steps(id(half), id(whole))]).toEqual([3, 4]);
    // How the kept counts spell the half is no name of a file.
    expect(ask(f, { from: `session:${listed}`, to: `file:${owner.id}:src/\0d800.ts` })).toMatchObject({ found: false });
  });

  it("counts no voided Session in a co-change while the index still holds it, and says the count may be short", () => {
    const f = fixture({ onDisk: true });
    const owner = f.project("p");
    const files = ["src/a.ts", "src/b.ts"];
    const ids = [1, 2, 3, 4].map((day) => f.finalize(owner, `s${day}`, { completedAt: at(day), files }));
    settle(f.db, SESSION_PATHS);
    const query = {
      projectId: owner.id,
      from: `file:${owner.id}:src/a.ts`,
      to: `file:${owner.id}:src/b.ts`,
      includeDerived: true,
    };
    const whileBehind = (voided: number) => {
      const mark = f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?");
      for (const id of ids.slice(0, voided)) mark.run(at(9), id);
      const answer = whileWriteLocked(f.db, () => f.store.getGraphPath(query)) as unknown as PathResult;
      for (const id of ids.slice(0, voided)) mark.run(null, id);
      return answer;
    };
    // Three left: still a relation, from their count. Two left: the files share a Session and nothing more.
    const three = whileBehind(1);
    expect(three.steps.map((step) => step.reason)).toEqual(["3 筆 Session 同時修改了這兩個檔案"]);
    expect(three.completeness.state).toBe("pending");
    expect(whileBehind(2).steps).toHaveLength(2);
    expect(ask(f, query)).toMatchObject({ found: true, completeness: { state: "complete" } });
  });

  describe("while the path index does not hold every Session", () => {
    /** a.ts and b.ts share the Session `both`; `lone` lists c.ts only. */
    function shared(options = {}) {
      const f = fixture(options);
      const owner = f.project("p");
      const both = f.finalize(owner, "both", { completedAt: at(1), files: ["src/a.ts", "src/b.ts"] });
      const lone = f.finalize(owner, "lone", { completedAt: at(2), files: ["src/c.ts"] });
      const file = (name: string) => `file:${owner.id}:src/${name}.ts`;
      return { f, owner, both, lone, file };
    }
    const NOT_EVIDENCE = "不能當成兩者沒有關係";

    it("answers a new database's first Session as rebuilding, reads none of the index, and answers in full once built", () => {
      const f = fixture();
      const owner = f.project("p");
      const only = f.finalize(owner, "first", { completedAt: at(1), files: ["src/a.ts", "src/b.ts"] });
      const query = { from: `file:${owner.id}:src/a.ts`, to: `file:${owner.id}:src/b.ts` };
      const first = f.store.getGraphPath(query) as unknown as PathResult;
      expect(first).toMatchObject({ found: false, completeness: { state: "pending", reason: "rebuilding" } });
      expect(first.reason).toContain(NOT_EVIDENCE);
      // Even the Session's own file: whether a file is there is what the index says.
      expect(f.store.getGraphPath({ from: `session:${only}`, to: query.to })).toMatchObject({
        found: false,
        completeness: { state: "pending", reason: "rebuilding" },
      });
      expect(ask(f, query)).toMatchObject({ found: true, steps: [{}, {}], completeness: { state: "complete" } });
    });

    it("answers from no half-built row while it is rebuilt", () => {
      const { f, owner, file } = shared();
      settle(f.db, SESSION_PATHS);
      resetProjection(f.db, SESSION_PATHS);
      slice(f.db, SESSION_PATHS, "walk", 1);
      const built = f.db
        .prepare("SELECT id FROM sessions WHERE walk_seq IN (SELECT session_walk_seq FROM session_paths)")
        .all() as Array<{ id: string }>;
      expect(built).toHaveLength(1);
      const [{ path }] = f.db.prepare("SELECT path_exact AS path FROM session_paths").all() as [{ path: string }];
      // Its own file is one relation away, and the rows that say so are there.
      for (const from of [file("a"), `session:${built[0]!.id}`]) {
        const answer = f.store.getGraphPath({ from, to: `file:${owner.id}:${path}` }) as unknown as PathResult;
        expect(answer).toMatchObject({ found: false, completeness: { state: "pending", reason: "rebuilding" } });
        expect(answer.reason).toContain(NOT_EVIDENCE);
      }
    });

    it("says a passed-over Session may hold a shorter path or the missing one", () => {
      const { f, both, lone, file } = shared();
      f.db.prepare("UPDATE sessions SET changed_files_json = '[' WHERE id = ?").run(lone);
      const found = ask(f, { from: file("a"), to: file("b") }) as unknown as PathResult;
      expect(found).toMatchObject({ found: true, completeness: { state: "pending", reason: "skipped" } });
      expect(found.reason).toContain("可能有更短的路徑");
      const missing = ask(f, { from: file("a"), to: file("c") }) as unknown as PathResult;
      expect(missing).toMatchObject({ found: false, completeness: { state: "pending", reason: "skipped" } });
      expect(missing.reason).toContain(NOT_EVIDENCE);
      // One recorded relation is the shortest there can be, whatever the index lacks.
      const one = ask(f, { from: `session:${both}`, to: file("a") }) as unknown as PathResult;
      expect(one).toMatchObject({ found: true, steps: [{}], completeness: { state: "complete" } });
      expect(one.reason).toBeUndefined();
    });

    it("is told as behind by a read-only store, which cannot catch it up", () => {
      const { f, owner, file } = shared({ onDisk: true });
      settle(f.db, SESSION_PATHS);
      f.finalize(owner, "later", { completedAt: at(3), files: ["src/b.ts", "src/c.ts"] });
      const { file: path } = f.db.prepare("SELECT file FROM pragma_database_list WHERE name = 'main'").get() as {
        file: string;
      };
      const reader = new WorkIntelligenceStore(path, {
        mode: "read-only",
        expectedSchemaVersion: LATEST_SCHEMA_VERSION,
      });
      try {
        const query = { from: file("a"), to: file("c") };
        expect(reader.getGraphPath(query)).toMatchObject({ completeness: { state: "pending", reason: "behind" } });
        // The writable store catches up before it reads.
        expect(f.store.getGraphPath(query)).toMatchObject({ found: true, completeness: { state: "complete" } });
        expect(reader.getGraphPath(query)).toMatchObject({ found: true, completeness: { state: "complete" } });
      } finally {
        reader.close();
      }
    });
  });

  it("pays for the index rows of Sessions that only renamed the file away, so they cannot outgrow the meter", () => {
    const f = fixture();
    const owner = f.project("p");
    f.finalize(owner, "listed", { completedAt: at(1), files: ["src/old.ts"] });
    const lone = f.finalize(f.project("q"), "lone", { completedAt: at(1), files: ["src/lone.ts"] });
    const template = f.db.prepare("SELECT * FROM sessions WHERE project_id = ?").get(owner.id) as Record<
      string,
      unknown
    >;
    const add = copyRows(f.db, "sessions", template);
    f.db.exec("BEGIN");
    for (let index = 0; index < 1_500; index += 1) {
      const stamp = new Date(Date.UTC(2026, 0, 2) + index * 1_000).toISOString();
      add({
        id: `renamed-${index}`,
        idempotency_key: `renamed-${index}`,
        external_session_id: null,
        completed_at: stamp,
        created_at: stamp,
        updated_at: stamp,
        changed_files_json: '["src/new.ts"]',
        changed_file_changes_json: '[{"status":"renamed","path":"src/new.ts","previousPath":"src/old.ts"}]',
      });
    }
    f.db.exec("COMMIT");
    settle(f.db, SESSION_PATHS);
    const from = `file:${owner.id}:src/old.ts`;
    // Those rows make the file the heavier end, so an end with no way out is read first and proves there is no path.
    expect(ask(f, { from, to: `session:${lone}` })).toMatchObject({
      found: false,
      completeness: { state: "complete" },
    });
    const large = f.project("large");
    manySessions(f, large, "large", 1_200, []);
    settle(f.db, SESSION_PATHS);
    const { value, totals } = withReadProbe(f.db, () => ask(f, { from, to: `project:${large.id}` }));
    expect(value).toMatchObject({
      found: false,
      completeness: { state: "partial", unresumable: { window: "graph.pathSearch", examined: 1_000, limit: 1_000 } },
    });
    const relations = [...totals.bySql].filter(([sql]) => sql.includes("sp.broad AS broad"));
    expect(relations.reduce((sum, [, { rows }]) => sum + rows, 0)).toBeLessThan(1_002);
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
    const result = ask(f, {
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
      const result = ask(f, { from, to }) as unknown as PathResult;
      expect(result.found).toBe(false);
      expect(result.completeness).toEqual({ state: "complete" });
    }
  });

  it.each([
    ["no relation", false],
    ["a saved link between the two Sessions", true],
  ] as const)(
    "finds a path made of recorded relations between two files of a project of more than 10,000 Sessions (%s)",
    (_label, linked) => {
      const f = fixture();
      const owner = f.project("huge");
      const a = f.finalize(owner, "a", { completedAt: at(1), files: ["src/a.ts"] });
      const b = f.finalize(owner, "b", { completedAt: at(2), files: ["src/b.ts"] });
      if (linked)
        f.store.linkSessions({ sessionId: b, relatedSessionId: a, relation: "related", linked: true }, "agent");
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
      const result = ask(f, {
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
      // A file's Sessions come from the index, so the size of the project does not reach the search.
      expect(result.completeness).toEqual({ state: "complete" });
      expect(result.steps.length).toBeGreaterThan(0);
      for (const step of result.steps) {
        expect(step.edge.provenance).toBe("recorded");
        expect([step.edge.from, step.edge.to].sort()).toEqual([step.from.id, step.to.id].sort());
      }
      expect(result.steps[0]?.from.id).toBe(`file:${owner.id}:src/a.ts`);
      expect(result.steps.at(-1)?.to.id).toBe(`file:${owner.id}:src/b.ts`);
    },
  );

  it("expands a whole level: the one link between two files' 60 Sessions each is their oldest", () => {
    const f = fixture();
    const owner = f.project("wide");
    const [a, b] = ["src/a.ts", "src/b.ts"].map((file) =>
      Array.from({ length: 60 }, (_, index) =>
        f.finalize(owner, `${file} ${index}`, { completedAt: at(1 + (index % 28), index >> 2), files: [file] }),
      ),
    ) as [string[], string[]];
    const oldest = (ids: string[]) =>
      f.db
        .prepare("SELECT id FROM sessions WHERE id IN (SELECT value FROM json_each(?)) ORDER BY completed_at, walk_seq")
        .get(JSON.stringify(ids))!.id as string;
    f.store.linkSessions(
      { sessionId: oldest(a), relatedSessionId: oldest(b), relation: "related", linked: true },
      "agent",
    );
    const answer = ask(f, { from: `file:${owner.id}:src/a.ts`, to: `file:${owner.id}:src/b.ts` });
    // Through the project it would be four.
    expect(answer).toMatchObject({ found: true, completeness: { state: "complete" } });
    expect((answer as unknown as PathResult).steps).toHaveLength(3);
  });

  it("returns the shorter of two routes that meet in the same search", () => {
    const f = fixture();
    const one = f.project("one");
    const two = f.project("two");
    const start = f.finalize(one, "start", { completedAt: at(1), files: ["src/shared.ts"] });
    const end = f.finalize(two, "end", { completedAt: at(1), files: ["src/end.ts"] });
    const near = f.finalize(one, "near", { completedAt: at(2), files: ["src/shared.ts"] });
    const quick = f.finalize(two, "quick", { completedAt: at(2), files: ["src/quick.ts"] });
    // Long: start - shared.ts - near - end (three steps). Short: start - quick - end (two steps).
    f.store.linkSessions({ sessionId: near, relatedSessionId: end, relation: "related", linked: true }, "agent");
    f.store.linkSessions({ sessionId: start, relatedSessionId: quick, relation: "related", linked: true }, "agent");
    f.store.linkSessions({ sessionId: quick, relatedSessionId: end, relation: "related", linked: true }, "agent");
    const result = ask(f, { from: `session:${start}`, to: `session:${end}` }) as unknown as PathResult;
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
    const seen = { worlds: 0, complete: 0, partial: 0 };

    it.each(budgetWorlds)(
      "under small budgets is complete and equal to the reference, or partial with no path (%s world %i)",
      (_shape, seed, world) => {
        const { f, queries } = world(seed);
        for (const query of queries) {
          const graph = referenceGraph(f.db, query.projectId);
          const expected =
            graph.has(query.from) && graph.has(query.to) ? distance(graph, query.from, query.to) : undefined;
          for (const maxEdges of [1, 2, 3, 5, 8, 13, 21]) {
            const result = searchWith(f, { maxEdges }, query);
            if (result.completeness.state === "complete") {
              seen.complete += 1;
              expect(result.found).toBe(expected !== undefined);
              if (expected !== undefined) expect(result.steps).toHaveLength(expected);
              if (result.found) expectValidPath(graph, result, query.from, query.to);
            } else {
              // The first shared node closes a shortest path, so a search the meter ended holds none.
              seen.partial += 1;
              expect(result.found).toBe(false);
            }
          }
        }
        seen.worlds += 1;
      },
    );

    // Both outcomes occur, so the checks above are not vacuous. Runs only when every world above ran.
    it("under small budgets reaches both the complete and the partial outcome across the worlds", (context) => {
      if (seen.worlds !== budgetWorlds.length) context.skip();
      expect(seen.complete).toBeGreaterThan(0);
      expect(seen.partial).toBeGreaterThan(0);
    });

    /**
     * Two meetings one level apart: x0 to z0 through a file and a (4 steps) and through b (3 steps), where w's links read
     * a before b. The search once answered the first meeting it saw (review F2, S1).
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
      f.store.linkSessions({ sessionId: x0, relatedSessionId: b, relation: "related", linked: true }, "agent");
      f.store.linkSessions({ sessionId: z0, relatedSessionId: w, relation: "related", linked: true }, "agent");
      f.store.linkSessions({ sessionId: w, relatedSessionId: a, relation: "related", linked: true }, "agent");
      f.store.linkSessions({ sessionId: w, relatedSessionId: b, relation: "related", linked: true }, "agent");
      return { f, ids: { a, b, w, z0 }, query: { from: `session:${x0}`, to: `session:${z0}` } };
    }

    it("returns the shorter of two routes that meet one level apart (F2 S1)", () => {
      const { f, ids, query } = meetingOrderWorld();
      const result = searchWith(f, {}, query);
      expect(result.completeness).toEqual({ state: "complete" });
      expect(result.steps.map((step) => step.to.id)).toEqual([
        `session:${ids.b}`,
        `session:${ids.w}`,
        `session:${ids.z0}`,
      ]);
    });

    it("answers the shortest path or none yet, never a longer one, at every size of the meter (F2 S1)", () => {
      const { f, query } = meetingOrderWorld();
      const results = Array.from({ length: 40 }, (_, budget) => searchWith(f, { maxEdges: budget + 1 }, query));
      const lengths = results.map((result) =>
        result.found ? `${result.steps.length} ${result.completeness.state}` : `none ${result.completeness.state}`,
      );
      expect(new Set(lengths)).toEqual(new Set(["none partial", "3 complete"]));
      // More meter never loses an answer.
      expect(lengths.lastIndexOf("none partial")).toBeLessThan(lengths.indexOf("3 complete"));
    });

    it("finds the 2-step path behind 600 links to voided Sessions, and is partial when the budget is below them", () => {
      const f = fixture();
      const [p1, p2, p3] = [f.project("p1"), f.project("p2"), f.project("p3")];
      const start = f.finalize(p1, "S", { completedAt: at(1), files: [] });
      const target = f.finalize(p2, "T", { completedAt: at(3), files: [] });
      const middle = f.finalize(p3, "M", { completedAt: at(4), files: [] });
      deadLinks(f, start, 600, "dead");
      f.store.linkSessions({ sessionId: middle, relatedSessionId: start, relation: "related", linked: true }, "agent");
      f.store.linkSessions({ sessionId: middle, relatedSessionId: target, relation: "related", linked: true }, "agent");
      const query = { from: `session:${start}`, to: `session:${target}` };
      const result = ask(f, query) as unknown as PathResult;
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
      f.store.linkSessions({ sessionId: a, relatedSessionId: bridge, relation: "related", linked: true }, "agent");
      f.store.linkSessions({ sessionId: bridge, relatedSessionId: b, relation: "related", linked: true }, "agent");
      const lone = f.finalize(away, "lone", { completedAt: at(3), files: [] });
      const scoped = ask(f, {
        projectId: home.id,
        from: `session:${a}`,
        to: `session:${b}`,
      }) as unknown as PathResult;
      expect(scoped.completeness).toEqual({ state: "complete" });
      expect(scoped.steps).toHaveLength(2);
      expect(scoped.steps.flatMap((step) => [step.from.id, step.to.id])).not.toContain(`session:${bridge}`);
      // Unscoped, the link is a relation: a reaches the other project's Session in one step.
      const unscoped = ask(f, { from: `session:${a}`, to: `session:${bridge}` }) as unknown as PathResult;
      expect(unscoped.steps).toHaveLength(1);
      expect(ask(f, { from: `session:${lone}`, to: `session:${a}` })).toMatchObject({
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
        settle(f.db, SESSION_PATHS);
        const read = withReadProbe(f.db, () => ask(f, { from: `session:${hub}`, to: `session:${lone}` }));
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

    it("finds the target on the last candidate the meter allows, though more are left to read", () => {
      const f = fixture();
      const owner = f.project("p");
      const files = Array.from({ length: 10 }, (_, index) => `src/f-${index}.ts`);
      const wide = f.finalize(owner, "wide", { completedAt: at(1), files });
      manySessions(f, owner, "both", 30, ["src/f-4.ts", "src/a.ts"]);
      const [target, a] = ["src/f-4.ts", "src/a.ts"].map((file) => `file:${owner.id}:${file}`) as [string, string];
      for (const { query, needed } of [
        // The Session's fifth file, with five more and its project after it.
        { query: { from: `session:${wide}`, to: target }, needed: 5 },
        // The third Session both files share makes them related, right after its own relation; 27 more follow.
        { query: { from: a, to: target, includeDerived: true }, needed: 4 },
      ]) {
        expect(searchWith(f, { maxEdges: needed }, query)).toMatchObject({
          found: true,
          steps: [{}],
          completeness: { state: "complete" },
        });
        expect(searchWith(f, { maxEdges: needed - 1 }, query)).toMatchObject({
          found: false,
          completeness: { state: "partial" },
        });
      }
    });

    /** The Sessions of projects counted to weigh the ends of a search. */
    const sessionsCounted = (f: Fixture, ends: { from: string; to: string }, state = "complete") => {
      const { value, totals } = withReadProbe(f.db, () => ask(f, ends));
      expect(value).toMatchObject({ completeness: { state } });
      return [...totals.bySql]
        .filter(([sql]) => sql.startsWith("SELECT 1 FROM sessions"))
        .reduce((sum, [, each]) => sum + each.rows, 0);
    };

    it("counts a project's Sessions no further than the meter to weigh it", () => {
      const counted = (sessions: number, others: number, state?: string) => {
        const f = fixture();
        const [large, other] = [f.project("large"), f.project("other")];
        manySessions(f, large, "large", sessions, []);
        manySessions(f, other, "other", others, []);
        settle(f.db, SESSION_PATHS);
        const [from, to] = [`project:${large.id}`, `project:${other.id}`];
        return [sessionsCounted(f, { from, to }, state), sessionsCounted(f, { from: to, to: from }, state)];
      };
      for (const others of [1, 20]) {
        expect(counted(1_500, others)).toEqual([others + others + 1, others + others + 1]);
        expect(counted(5_000, others)).toEqual(counted(1_500, others));
      }
      // Neither fits the meter: each is counted to one past it.
      expect(counted(1_500, 1_100, "partial")).toEqual([1_001 + 1_001, 1_001 + 1_001]);
    });

    it("counts a project's Sessions to one past a file's, whose own count is kept", () => {
      const counted = (sessions: number, listing: number) => {
        const f = fixture();
        const owner = f.project("large");
        manySessions(f, owner, "listing", listing, ["src/hot.ts"]);
        manySessions(f, owner, "other", sessions, []);
        settle(f.db, SESSION_PATHS);
        const [from, to] = [`project:${owner.id}`, `file:${owner.id}:src/hot.ts`];
        return [sessionsCounted(f, { from, to }), sessionsCounted(f, { from: to, to: from })];
      };
      for (const listing of [1, 15, 16, 56]) {
        expect(counted(1_100, listing)).toEqual([listing + 1, listing + 1]);
        expect(counted(2_200, listing)).toEqual([listing + 1, listing + 1]);
      }
    });

    it("reads a file's rows once to find the file and to weigh it, and leaves none of them open", () => {
      const f = fixture();
      const owner = f.project("spelled");
      manySessions(f, owner, "capital", 40, ["src/Hot.ts"]);
      manySessions(f, owner, "small", 40, ["src/hot.ts"], 3);
      settle(f.db, SESSION_PATHS);
      const file = (name: string) => `file:${owner.id}:src/${name}.ts`;
      for (const [from, to, found] of [
        [`project:${owner.id}`, file("Hot"), true],
        [file("hot"), `project:${owner.id}`, true],
        [file("hot"), file("Hot"), true],
        [file("Hot"), file("Hot"), true],
        [file("Hot"), file("none"), false],
      ] as const) {
        const { value, totals } = withReadProbe(f.db, () => ask(f, { from, to }));
        expect(value).toMatchObject({ found, completeness: { state: "complete" } });
        const reads = [...totals.bySql].filter(([sql]) => /^SELECT (1 AS rows|sp\.changed)/.test(sql));
        expect(reads.length).toBeGreaterThan(0);
        // Two files are two questions, though of one text.
        const files = [from, to].filter((id, index, ends) => id.startsWith("file:") && ends.indexOf(id) === index);
        for (const [sql, { executions }] of reads) expect(executions, sql).toBeLessThanOrEqual(files.length);
        // SQLite refuses it while any statement is still open.
        f.db.exec("VACUUM");
      }
    });

    it("weighs a project by its Knowledge too, which reading it takes as well", () => {
      const f = fixture();
      const [noted, other] = [f.project("noted"), f.project("other")];
      manySessions(f, noted, "noted", 2, []);
      manySessions(f, other, "other", 20, []);
      f.store.recordKnowledge(
        {
          projectRoot: noted.root,
          idempotencyKey: "note",
          kind: "pattern",
          title: "Note",
          body: "Body",
        },
        "agent",
      );
      const add = copyRows(f.db, "knowledge", f.db.prepare("SELECT * FROM knowledge").get() as never);
      for (let index = 0; index < 1_100; index += 1) add({ id: `note-${index}`, idempotency_key: `note-${index}` });
      const [from, to] = [`project:${noted.id}`, `project:${other.id}`];
      for (const ends of [
        { from, to },
        { from: to, to: from },
      ])
        expect(ask(f, ends)).toMatchObject({ found: false, completeness: { state: "complete" } });
    });

    it("reads no changed files for a neighbour it does not expand", () => {
      const filesRead = (neighbours: number) => {
        const f = fixture();
        const owner = f.project("probe");
        const a = f.finalize(owner, "a", { completedAt: at(1), files: ["src/a.ts"] });
        const b = f.finalize(owner, "b", { completedAt: at(2), files: ["src/b.ts"] });
        for (let index = 0; index < neighbours; index += 1) {
          const other = f.finalize(owner, `n-${index}`, { completedAt: at(3, index), files: [`src/n-${index}.ts`] });
          f.store.linkSessions({ sessionId: a, relatedSessionId: other, relation: "related", linked: true }, "agent");
        }
        f.store.linkSessions({ sessionId: a, relatedSessionId: b, relation: "related", linked: true }, "agent");
        settle(f.db, SESSION_PATHS);
        const read = withReadProbe(f.db, () => ask(f, { from: `session:${a}`, to: `session:${b}` }));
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
      settle(f.db, SESSION_PATHS);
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
  const path = ask(f, {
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
