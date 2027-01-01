import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { GraphResult } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { capture, declaredOrder, explain } from "../helpers/query-plan.js";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { expectStampInvariant } from "../helpers/stamp-invariant.js";

function walk(maxEdges: number | undefined, pageSize: number) {
  const f = fixture();
  const owner = f.project("walk");
  const files = ["a.ts", "b.ts", "c.ts", "d.ts"];
  const ids = Array.from({ length: 6 }, (_, index) =>
    f.finalize(owner, `w-${index}`, { completedAt: at(1, index), files }),
  );
  f.store.linkSessions({ sessionId: ids[2]!, relatedSessionId: ids[1]!, relation: "related", linked: true }, "agent");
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

function pagesOf(store: WorkIntelligenceStore, options: Record<string, unknown>): GraphResult[] {
  const pages: GraphResult[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 2_000; guard += 1) {
    const page = store.getGraph({ ...options, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "graph") throw new Error(`Got ${page.outcome}.`);
    pages.push(page);
    if (!page.nextCursor) return pages;
    cursor = page.nextCursor;
  }
  throw new Error("The walk did not end.");
}

/** A project of `sessions` Sessions, each with two changed files, two active Knowledge items, two Evidence items and a link. */
function rich(sessions: number) {
  const f = fixture();
  const owner = f.project("rich");
  const ids = Array.from({ length: sessions }, (_, index) =>
    f.finalize(owner, `r-${index}`, { completedAt: at(10, index), files: [`src/r-${index % 3}.ts`, "src/shared.ts"] }),
  );
  const knowledge = f.store.recordKnowledge(
    {
      projectRoot: owner.root,
      idempotencyKey: "rich-template",
      kind: "gotcha",
      title: "Template",
      body: "Template body.",
    },
    "agent",
  );
  if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
  const evidence = f.store.attachEvidence({ sessionId: ids[0]!, kind: "url", reference: "https://example.test/rich" });
  if (evidence.outcome !== "evidence_attached") throw new Error("Expected Evidence.");
  const template = (table: string) =>
    f.db.prepare(`SELECT * FROM ${table} WHERE project_id = ? LIMIT 1`).get(owner.id) as Record<string, unknown>;
  const addKnowledge = copyRows(f.db, "knowledge", template("knowledge"));
  const copyEvidence = copyRows(f.db, "evidence", template("evidence"));
  const addSession = copyRows(f.db, "sessions", template("sessions"));
  const addLink = copyRows(f.db, "session_links", {
    id: "",
    session_id: "",
    related_session_id: "",
    relation: "related",
    source: "agent",
    created_at: at(0),
    removed_at: null,
  });
  let serial = 0;
  const next = (prefix: string) => `${prefix}-${String((serial += 1)).padStart(6, "0")}`;
  const addEvidence = (row: Record<string, unknown>) => {
    const id = next("e");
    copyEvidence({ id, reference: `https://example.test/${id}`, ...row });
  };
  for (const [index, id] of ids.entries()) {
    for (let item = 0; item < 2; item += 1) {
      const key = next("k");
      addKnowledge({ id: key, idempotency_key: key, session_id: id, updated_at: at(10, index) });
      addEvidence({ session_id: id, captured_at: at(10, index) });
    }
    addLink({ id: next("l"), session_id: id, related_session_id: ids[(index + 1) % ids.length]! });
  }
  return {
    f,
    owner,
    ids,
    /** Rows the page must not read: older history, voided Sessions, archived Knowledge, voided Evidence, removed links. */
    inflate(count: number) {
      for (let index = 0; index < count; index += 1) {
        const older = next("old");
        addSession({ id: older, idempotency_key: older, completed_at: at(1, 0), started_at: at(1, 0) });
        const key = next("k");
        addKnowledge({ id: key, idempotency_key: key, session_id: older, updated_at: at(1, 0) });
        addEvidence({ session_id: older, captured_at: at(1, 0) });
        const voided = next("void");
        addSession({ id: voided, idempotency_key: voided, completed_at: at(20, 0), voided_at: at(21, 0) });
        for (const id of ids) {
          const archived = next("k");
          addKnowledge({
            id: archived,
            idempotency_key: archived,
            session_id: id,
            status: "archived",
            updated_at: at(30),
          });
          addEvidence({ session_id: id, captured_at: at(10), voided_at: at(30) });
          addLink({ id: next("l"), session_id: id, related_session_id: older, removed_at: at(30) });
        }
      }
    },
  };
}

/** The Knowledge nodes of a walk in first-seen order. */
function firstSeenKnowledge(pages: readonly GraphResult[]): string[] {
  const seen = new Set<string>();
  for (const page of pages)
    for (const node of page.nodes) if (node.kind === "knowledge") seen.add(node.id.slice("knowledge:".length));
  return [...seen];
}

function secondPage(store: WorkIntelligenceStore, options: Record<string, unknown>, db: DatabaseSync) {
  const first = store.getGraph(options);
  if (first.outcome !== "graph" || !first.nextCursor) throw new Error("Expected a second page.");
  const { value, totals } = withReadProbe(db, () => store.getGraph({ ...options, cursor: first.nextCursor }));
  if (value.outcome !== "graph") throw new Error(`Got ${value.outcome}.`);
  return { page: value, totals };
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

  it.each([1, 2])("raises a page size of %i to three nodes and two edges, and still sends every edge", (size) => {
    const { f, owner, ids } = rich(4);
    const pages = pagesOf(f.store, { projectId: owner.id, pageSize: size, maxEdges: size });
    for (const page of pages) {
      expect(page.truncation).toMatchObject({ nodeLimit: 3, edgeLimit: 2 });
      expect(page.nodes.length).toBeLessThanOrEqual(3);
      expect(page.edges.filter((edge) => edge.kind !== "session_link").length).toBeLessThanOrEqual(2);
    }
    const edges = new Set(pages.flatMap((page) => page.edges.map((edge) => edge.id)));
    for (const id of ids) {
      expect(edges.has(`contains:${owner.id}:${id}`), id).toBe(true);
      expect([...edges].filter((edge) => edge.startsWith(`has-knowledge:session:${id}:`))).toHaveLength(2);
      // The first Session also holds the Evidence the copies were made from.
      expect([...edges].filter((edge) => edge.startsWith(`has-evidence:${id}:`))).toHaveLength(id === ids[0] ? 3 : 2);
    }
    expect([...edges].filter((edge) => edge.startsWith("session_link:"))).toHaveLength(4);
  });

  it("sends every contains and project has-knowledge edge on an all-projects walk of small pages", () => {
    const f = fixture();
    const owners = [f.project("one"), f.project("two"), f.project("three")];
    const sessions = owners.flatMap((owner, project) =>
      Array.from({ length: 3 }, (_, index) => ({
        owner,
        id: f.finalize(owner, `${project}-${index}`, { completedAt: at(1, index * 3 + project), files: ["a.ts"] }),
      })),
    );
    const knowledge = owners.map((owner, index) => {
      const result = f.store.recordKnowledge(
        {
          projectRoot: owner.root,
          idempotencyKey: `orphan-${index}`,
          kind: "gotcha",
          title: `Orphan ${index}`,
          body: "Without a Session.",
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      return { owner, id: result.knowledge.id };
    });
    for (const pageSize of [3, 4, 5]) {
      const edges = new Set(pagesOf(f.store, { pageSize, maxEdges: 2 }).flatMap((page) => page.edges.map((e) => e.id)));
      for (const { owner, id } of sessions)
        expect(edges.has(`contains:${owner.id}:${id}`), `${pageSize} ${id}`).toBe(true);
      for (const { owner, id } of knowledge)
        expect(edges.has(`has-knowledge:project:${owner.id}:${id}`), `${pageSize} ${id}`).toBe(true);
    }
  });

  it("refuses a cursor of the earlier format and a cursor of another scope", () => {
    const { f, owner } = rich(4);
    const other = f.project("other");
    const earlier = Buffer.from(
      JSON.stringify({
        version: 2,
        phase: "sessions",
        projectOffset: 0,
        sessionOffset: 2,
        relationOffset: 0,
        scope: JSON.stringify(["", owner.id]),
      }),
      "utf8",
    ).toString("base64url");
    expect(f.store.getGraph({ projectId: owner.id, cursor: earlier })).toMatchObject({ outcome: "invalid_cursor" });
    const first = f.store.getGraph({ projectId: owner.id, limit: 1 });
    if (first.outcome !== "graph" || !first.nextCursor) throw new Error("Expected a cursor.");
    expect(f.store.getGraph({ projectId: other.id, cursor: first.nextCursor })).toEqual({
      outcome: "invalid_cursor",
      reason: "other_query",
    });
    expect(f.store.getGraph({ cursor: first.nextCursor })).toEqual({
      outcome: "invalid_cursor",
      reason: "other_query",
    });
  });

  it("counts the whole scope on the first page only, and marks a cut page partial with one truncation flag", () => {
    const { f, owner } = rich(6);
    const pages = pagesOf(f.store, { projectId: owner.id, limit: 2 });
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]!.totalNodesByKind).toEqual({ project: 1, session: 6, knowledge: 13, evidence: 13, file: 4 });
    for (const [index, page] of pages.entries()) {
      expect(page.totalNodes === undefined, `page ${index}`).toBe(index > 0);
      const partial = page.completeness.state === "partial";
      expect(partial).toBe(index < pages.length - 1);
      expect(page.truncation.nodesTruncated || page.truncation.edgesTruncated).toBe(partial);
      expect(page.truncation.nodesTruncated && page.truncation.edgesTruncated).toBe(false);
      expect("offset" in page.pageInfo).toBe(false);
    }
  });

  it("derives co-change edges from the page's own Sessions without another read", () => {
    const { f, owner } = rich(6);
    const options = { projectId: owner.id, limit: 4, coChangeMinSessions: 2 };
    // A connection reads its database identity once, in the first call that binds a cursor (I_id): one call on this
    // connection first, so what is compared is the two calls' own reads and not which of them came first.
    f.store.getGraph(options);
    const plain = withReadProbe(f.db, () => f.store.getGraph(options));
    const derived = withReadProbe(f.db, () => f.store.getGraph({ ...options, includeDerived: true }));
    expect(derived.totals.executions).toBe(plain.totals.executions);
    expect(derived.totals.rows).toBe(plain.totals.rows);
    if (derived.value.outcome !== "graph") throw new Error("Expected a graph.");
    const co = derived.value.edges.filter((edge) => edge.kind === "co_changed");
    // Four Sessions on the page, each changed src/shared.ts and src/r-<index mod 3>.ts: only shared.ts with r-2.ts (the
    // Sessions 5 and 2) is in two of them. The older Sessions, not on the page, are not counted.
    expect(co.map((edge) => [edge.from, edge.to].sort().join(" "))).toEqual([
      `file:${owner.id}:src/r-2.ts file:${owner.id}:src/shared.ts`,
    ]);
    const nodes = new Set(derived.value.nodes.map((node) => node.id));
    for (const edge of co) {
      expect(edge.provenance).toBe("derived");
      expect(nodes.has(edge.from) && nodes.has(edge.to)).toBe(true);
    }
  });
});

describe("the read cost of a graph page", () => {
  it("reads the same rows and statements whatever the older history and the rows it passes over", () => {
    const options = (id: string) => ({ projectId: id, limit: 4, pageSize: 200, maxEdges: 400 });
    const small = rich(12);
    const before = secondPage(small.f.store, options(small.owner.id), small.f.db);
    const large = rich(12);
    large.inflate(150);
    const after = secondPage(large.f.store, options(large.owner.id), large.f.db);
    expect(after.page.nodes.map((node) => node.label)).toEqual(before.page.nodes.map((node) => node.label));
    expect(after.totals.rows).toBe(before.totals.rows);
    expect(after.totals.executions).toBe(before.totals.executions);
    expect(after.totals.sortedRows).toBe(0);
    expect(after.totals.unbounded).toEqual([]);
  });

  it("reads per Session its key, its body and one row per relation it sends, and statements that do not grow with it", () => {
    const measure = (limit: number) => {
      const { f, owner } = rich(80);
      return secondPage(f.store, { projectId: owner.id, limit, pageSize: 500, maxEdges: 1_000 }, f.db);
    };
    const four = measure(8);
    const sixteen = measure(32);
    // Each Session: key, body, two Knowledge, two Evidence, one or two link candidates (its own and its neighbour's).
    const perSession = (sixteen.totals.rows - four.totals.rows) / 24;
    expect(perSession).toBeGreaterThanOrEqual(7);
    expect(perSession).toBeLessThanOrEqual(8);
    // Statements: the batches double in size, so four times the Sessions adds a batch or two, not a statement per Session.
    expect(sixteen.totals.executions - four.totals.executions).toBeLessThan(24);
  });

  it("reads one more head key per tracked project, not a page per project", () => {
    const f = fixture();
    const owners = Array.from({ length: 6 }, (_, index) => f.project(`p-${index}`));
    owners.forEach((owner, project) => {
      for (let index = 0; index < 8; index += 1)
        f.finalize(owner, `${project}-${index}`, { completedAt: at(1, index * 6 + project), files: [] });
    });
    const two = secondPage(f.store, { limit: 4, pageSize: 200 }, f.db);
    for (const owner of owners.slice(2)) f.store.updateProject(owner.id, { status: "paused" });
    const scoped = secondPage(f.store, { limit: 4, pageSize: 200 }, f.db);
    expect(two.totals.rows - scoped.totals.rows).toBeLessThanOrEqual(2 * 4);
  });

  it("reads each statement through its index, with no sort", () => {
    const { f, owner } = rich(12);
    const first = f.store.getGraph({ projectId: owner.id, limit: 4 });
    if (first.outcome !== "graph" || !first.nextCursor) throw new Error("Expected a cursor.");
    const calls = capture(f.db, /sessions|knowledge|evidence/, () =>
      f.store.getGraph({ projectId: owner.id, limit: 4, cursor: first.nextCursor }),
    );
    const plans = calls.map((call) => ({ sql: call.sql.replace(/\s+/g, " ").slice(0, 80), plan: explain(f.db, call) }));
    for (const { sql, plan } of plans)
      expect(plan, sql).not.toMatch(/USE TEMP B-TREE|SCAN (sessions|knowledge|evidence)\b(?! USING)/);
    const joined = plans.map((entry) => entry.plan).join("\n");
    expect(joined).toMatch(/idx_knowledge_session_active/);
    expect(joined).toMatch(/idx_evidence_session_live/);
  });

  it("declares each anchored read's order in full, the anchor's place then its index keys", () => {
    const { f, owner } = rich(12);
    const first = f.store.getGraph({ projectId: owner.id, limit: 4 });
    if (first.outcome !== "graph" || !first.nextCursor) throw new Error("Expected a cursor.");
    const calls = capture(f.db, /page_anchors a CROSS JOIN (sessions|knowledge|evidence) /, () =>
      f.store.getGraph({ projectId: owner.id, limit: 4, cursor: first.nextCursor }),
    );
    expect(new Set(calls.map((call) => declaredOrder(call.sql)))).toEqual(
      new Set(["a.pos", "a.pos, k.updated_at DESC, k.walk_seq DESC", "a.pos, e.captured_at, e.walk_seq"]),
    );
  });

  it("reads a declared order only from a final ORDER BY of plain keys", () => {
    expect(declaredOrder("SELECT 1 FROM t ORDER BY t.a,\n t.b DESC LIMIT ?")).toBe("t.a, t.b DESC");
    for (const sql of [
      "SELECT 1 FROM t ORDER BY lower(t.a)",
      "SELECT * FROM (SELECT 1 FROM t ORDER BY t.a)",
      "SELECT 1",
    ])
      expect(() => declaredOrder(sql), sql).toThrow("No final ORDER BY");
  });
});

/** Pages with no node and no edge. */
function emptyPages(pages: readonly GraphResult[]): number {
  return pages.filter((page) => page.nodes.length === 0 && page.edges.length === 0).length;
}

describe("the end of the walk: Knowledge without a live Session (H2 of the graph red team)", () => {
  it("lists something on every page when all Knowledge sits on live Sessions", () => {
    const { f, owner } = rich(150);
    const pages = pagesOf(f.store, { projectId: owner.id, pageSize: 30, maxEdges: 60 });
    expect(emptyPages(pages)).toBe(0);
    // The walk ends with the last Session: nothing is left to pass over after it.
    expect(pages.at(-1)!.nodes.some((node) => node.kind === "session")).toBe(true);
  });

  it("lists Knowledge under voided Sessions, then Knowledge that cites no Session, and nothing else", () => {
    const f = fixture();
    const owner = f.project("tail");
    const live = f.finalize(owner, "live", { completedAt: at(1), files: [] });
    const voided = [0, 1, 2].map((index) =>
      f.finalize(owner, `voided-${index}`, { completedAt: at(2, index), files: [] }),
    );
    const record = (key: string, sessionId?: string) => {
      const result = f.store.recordKnowledge(
        {
          projectRoot: owner.root,
          idempotencyKey: key,
          kind: "gotcha",
          title: key,
          body: "Tail.",
          ...(sessionId ? { sessionId } : {}),
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      return result.knowledge.id;
    };
    const onLive = record("on-live", live);
    const unattached = [record("unattached-a"), record("unattached-b")];
    // Five under the newest voided Session, so a page of three nodes ends inside it; none under the second.
    const underNewest = [0, 1, 2, 3, 4].map((index) => record(`under-newest-${index}`, voided[2]));
    const underOldest = record("under-oldest", voided[0]);
    for (const id of voided) f.store.setSessionVoid({ sessionId: id, voided: true, reason: "synthetic" });
    for (const pageSize of [3, 4, 180]) {
      const pages = pagesOf(f.store, { projectId: owner.id, pageSize, maxEdges: 2 });
      const order = firstSeenKnowledge(pages);
      // Voided Sessions come first, so a voided Session deleted mid-walk moves its Knowledge to a step still ahead.
      expect(order, `${pageSize}`).toEqual([onLive, ...underNewest.reverse(), underOldest, ...unattached.reverse()]);
      unattached.reverse();
      underNewest.reverse();
      const edges = new Set(pages.flatMap((page) => page.edges.map((edge) => edge.id)));
      for (const id of order.slice(1)) expect(edges.has(`has-knowledge:project:${owner.id}:${id}`), id).toBe(true);
      expect(emptyPages(pages), `${pageSize}`).toBe(0);
    }
  });

  it("reads at most a meter of voided Sessions per page, so only voided Sessions without Knowledge leave a page empty", () => {
    const f = fixture();
    const owner = f.project("voided");
    const template = f.finalize(owner, "template", { completedAt: at(1), files: [] });
    const addSession = copyRows(
      f.db,
      "sessions",
      f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(template) as Record<string, unknown>,
    );
    const knowledge = f.store.recordKnowledge(
      {
        projectRoot: owner.root,
        idempotencyKey: "under-voided",
        kind: "gotcha",
        title: "Under the oldest voided Session",
        body: "Tail.",
        sessionId: template,
      },
      "agent",
    );
    if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    f.store.setSessionVoid({ sessionId: template, voided: true, reason: "synthetic" });
    let added = 0;
    const measure = (count: number) => {
      for (let index = 0; index < count; index += 1) {
        const id = `v-${String((added += 1)).padStart(5, "0")}`;
        addSession({ id, idempotency_key: id, completed_at: at(2, index), voided_at: at(3) });
      }
      const pages = pagesOf(f.store, { projectId: owner.id, pageSize: 20 });
      const rows = pages.slice(1).map((page, index) => {
        const { totals } = withReadProbe(f.db, () =>
          f.store.getGraph({ projectId: owner.id, pageSize: 20, cursor: pages[index]!.nextCursor }),
        );
        return totals.rows;
      });
      return { pages, rows };
    };
    const small = measure(30);
    const large = measure(300);
    const larger = measure(300);
    // Every page decides as many voided Sessions as its meter, its node limit of 20, allows: 30, 330 and then 630 of
    // them without Knowledge, and the one with Knowledge last.
    for (const [{ pages }, voided] of [
      [small, 30],
      [large, 330],
      [larger, 630],
    ] as const) {
      expect(firstSeenKnowledge(pages)).toEqual([knowledge.knowledge.id]);
      expect(pages.length).toBe(Math.ceil((voided + 1) / 20));
      expect(emptyPages(pages)).toBeLessThanOrEqual(Math.floor(voided / 20));
    }
    // A full page reads the same rows however many voided Sessions follow it.
    expect(Math.max(...larger.rows)).toBe(Math.max(...large.rows));
  });

  it("reads the tail through its two partial indexes, with no sort", () => {
    const f = fixture();
    const owner = f.project("tail-plans");
    const ids = [0, 1, 2].map((index) => f.finalize(owner, `t-${index}`, { completedAt: at(1, index), files: [] }));
    for (const [index, id] of ids.entries()) {
      // Four under the newest voided Session: a page of three nodes ends inside it, so a page resumes there.
      const cited = index === 2 ? [id, id, id, id, undefined] : [id, undefined];
      for (const [item, sessionId] of cited.entries()) {
        const result = f.store.recordKnowledge(
          {
            projectRoot: owner.root,
            idempotencyKey: `k-${index}-${item}-${sessionId ?? "none"}`,
            kind: "gotcha",
            title: `K ${index}`,
            body: "Tail.",
            ...(sessionId ? { sessionId } : {}),
          },
          "agent",
        );
        if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      }
      if (index > 0) f.store.setSessionVoid({ sessionId: id, voided: true, reason: "synthetic" });
    }
    // The pages after the first: the first page's totals are a phase 2 read (P2-6d).
    const options = { projectId: owner.id, pageSize: 3 };
    const walked = pagesOf(f.store, options).map((page) => page.nextCursor);
    const calls = capture(f.db, /knowledge|sessions/, () => {
      for (const cursor of walked.slice(0, -1)) f.store.getGraph({ ...options, cursor });
    });
    const plans = calls.map((call) => explain(f.db, call)).join("\n");
    expect(plans).toMatch(/idx_knowledge_project_unattached/);
    expect(plans).toMatch(/idx_sessions_project_voided_walk/);
    // The read that resumes inside a voided Session ran, by its unique stamp.
    const resumed = calls.filter((call) => /s\.walk_seq = \? AND s\.voided_at IS NOT NULL/.test(call.sql));
    expect(resumed.length).toBeGreaterThan(0);
    for (const call of resumed) expect(explain(f.db, call)).toMatch(/ux_sessions_walk_seq/);
    // EXPLAIN names a table by its alias in these reads.
    expect(plans).not.toMatch(/USE TEMP B-TREE|SCAN (sessions|knowledge|s|k)\b(?! USING)/);
  });
});

describe("the plans of a graph page", () => {
  it("read each table through its index and without a sort", () => {
    const world = rich(8);
    const { f, owner, ids } = world;
    const record = (key: string, sessionId?: string) => {
      const result = f.store.recordKnowledge(
        {
          projectRoot: owner.root,
          idempotencyKey: key,
          kind: "gotcha",
          title: key,
          body: "Tail.",
          ...(sessionId ? { sessionId } : {}),
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      return result.knowledge.id;
    };
    record("unattached-a");
    record("under-voided", ids[0]);
    f.store.setSessionVoid({ sessionId: ids[0]!, voided: true, reason: "synthetic" });
    // Seven more cite no Session: a page of six nodes ends among them, so a cursor resumes inside the tail.
    for (let index = 0; index < 7; index += 1) record(`unattached-${index}`);
    world.inflate(3);
    const options = { projectId: owner.id, pageSize: 6, maxEdges: 6 };
    const walked = pagesOf(f.store, options);
    const cursors = walked.map((page) => page.nextCursor).filter((cursor): cursor is string => cursor !== undefined);
    const plansIn = () => {
      const calls = capture(f.db, /sessions|knowledge|evidence|session_links/, () => {
        // The first page of the project and of every project, then each later page.
        f.store.getGraph(options);
        f.store.getGraph({ pageSize: 6, maxEdges: 6 });
        for (const cursor of cursors) f.store.getGraph({ ...options, cursor });
      }).filter((call) => !/^\s*SELECT COUNT\(/.test(call.sql)); // The first page's totals are a phase 2 read (P2-6d).
      // A seek of one Session by id may use the primary key or `idx_sessions_id_project` (id first): the same one row.
      const plans = new Map(
        calls.map((call) => [
          call.sql,
          explain(f.db, call).replace(/idx_sessions_id_project \(id=\?\)/g, "sqlite_autoindex_sessions_1 (id=?)"),
        ]),
      );
      for (const [sql, plan] of plans)
        expect(plan, sql.slice(0, 90)).not.toMatch(/USE TEMP B-TREE|SCAN (s|k|e|l)\b(?! USING)|SCAN p\b/);
      return plans;
    };
    const reference = plansIn();
    expect([...reference.values()].join("\n")).toMatch(/idx_knowledge_project_unattached/);
    expect([...reference.values()].join("\n")).toMatch(/idx_sessions_project_voided_walk/);
    expect([...reference.values()].join("\n")).toMatch(/sqlite_autoindex_sessions_1/);
    // Every Knowledge item cites a Session of its own project or none (migration 61), so no read decides which. What
    // tells a damaged verification asks the entries of its own text.
    expect([...reference.keys()].join("\n")).not.toMatch(/NOT EXISTS \(\s*SELECT 1\s+FROM\s+(?!json_each\()/);
  });
});

describe("the indexes migration 59 keeps", () => {
  it("still serve the readers that read a Session's Knowledge and Evidence of every status", () => {
    const { f, owner, ids } = rich(4);
    const plans = (action: () => void) =>
      capture(f.db, /FROM (knowledge|evidence) /, action)
        .map((call) => explain(f.db, call))
        .join("\n");
    // The Session detail and the path search read archived Knowledge and voided Evidence too: the walk's partial indexes
    // cannot serve them.
    const detail = plans(() => f.store.getSessionDetail(ids[0]!));
    expect(detail).toMatch(/idx_knowledge_session_updated/);
    expect(detail).toMatch(/idx_evidence_session_captured/);
    const path = plans(() =>
      f.store.getGraphPath({ projectId: owner.id, from: `session:${ids[0]}`, to: `session:${ids[3]}` }),
    );
    expect(path).toMatch(/idx_knowledge_session_updated/);
    expect(path).toMatch(/idx_evidence_session_captured/);
    expect(`${detail}\n${path}`).not.toMatch(/idx_knowledge_session_active|idx_evidence_session_live/);
  });
});

describe("migration 59", () => {
  it("numbers existing Evidence in rowid order above the counter and adds the walk's two indexes", () => {
    const f = fixture();
    const owner = f.project("migrate");
    const sessionId = f.finalize(owner, "m-0", { completedAt: at(1), files: [] });
    undoMigrationsAfter(f.db, 57);
    expect(
      f.db.prepare("SELECT name FROM pragma_table_info('evidence') WHERE name = 'walk_seq'").get(),
    ).toBeUndefined();
    const insert = f.db.prepare(
      `INSERT INTO evidence (id, session_id, project_id, kind, reference, captured_at) VALUES (?, ?, ?, 'url', ?, ?)`,
    );
    // Ids and times out of insertion order: the stamp follows the rowid.
    for (const [id, time] of [
      ["e-c", at(3)],
      ["e-a", at(1)],
      ["e-b", at(1)],
    ] as const)
      insert.run(id, sessionId, owner.id, `https://example.test/${id}`, time);
    const base = (f.db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number })
      .data_revision;
    f.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(f.db, { timeHashes: null });
    f.db.exec("COMMIT");
    expect(f.db.prepare("SELECT id, walk_seq FROM evidence ORDER BY rowid").all()).toEqual([
      { id: "e-c", walk_seq: base + 1 },
      { id: "e-a", walk_seq: base + 2 },
      { id: "e-b", walk_seq: base + 3 },
    ]);
    expectStampInvariant(f.db, "after migration 59");
    const indexes = (
      f.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "idx_knowledge_session_active",
        "idx_evidence_session_live",
        "idx_knowledge_session_updated",
        "idx_evidence_session_captured",
      ]),
    );
    // A new Evidence item after the migration is numbered above every existing one.
    insert.run("e-new", sessionId, owner.id, "https://example.test/e-new", at(0));
    const { walk_seq: stamp } = f.db.prepare("SELECT walk_seq FROM evidence WHERE id = 'e-new'").get() as {
      walk_seq: number;
    };
    expect(stamp).toBeGreaterThan(base + 3);
  });
});

describe("Knowledge under its Session", () => {
  it("is refused when the Session belongs to another project", () => {
    const f = fixture();
    const alpha = f.project("alpha");
    const beta = f.project("beta");
    const alphaSession = f.finalize(alpha, "a-0", { completedAt: at(1), files: [] });
    const result = f.store.recordKnowledge(
      {
        projectRoot: beta.root,
        idempotencyKey: "cross",
        kind: "gotcha",
        title: "Cross",
        body: "Cites another project's Session.",
        sessionId: alphaSession,
      },
      "agent",
    );
    expect(result).toEqual({ outcome: "not_found", sessionId: alphaSession });
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM knowledge WHERE session_id = ?").get(alphaSession)).toEqual({
      count: 0,
    });
  });
});

describe("migration 61: a Knowledge item cites a Session of its own project or none", () => {
  /** Project B's items citing project A's live and voided Sessions, as an import of 1.4-1.6 could leave them. */
  function legacyWorld() {
    const f = fixture();
    const alpha = f.project("alpha");
    const beta = f.project("beta");
    const record = (owner: { root: string }, key: string, sessionId?: string) => {
      const result = f.store.recordKnowledge(
        {
          projectRoot: owner.root,
          idempotencyKey: key,
          kind: "gotcha",
          title: key,
          body: "Legacy.",
          ...(sessionId ? { sessionId } : {}),
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      return result.knowledge.id;
    };
    const live = f.finalize(alpha, "a-0", { completedAt: at(1, 0), files: [] });
    const voided = f.finalize(alpha, "a-1", { completedAt: at(1, 1), files: [] });
    const betaSession = f.finalize(beta, "b-0", { completedAt: at(2), files: [] });
    const own = [record(alpha, "alpha-own", live), record(beta, "beta-own", betaSession), record(beta, "beta-none")];
    const crossing = [0, 1, 2, 3].map((index) => record(beta, `beta-on-alpha-${index}`));
    f.store.setSessionVoid({ sessionId: voided, voided: true, reason: "synthetic" });
    undoMigrationsAfter(f.db, 59);
    const move = f.db.prepare("UPDATE knowledge SET session_id = ? WHERE id = ?");
    for (const [index, id] of crossing.entries()) move.run(index < 2 ? live : voided, id);
    return { f, alpha, beta, live, own, crossing };
  }

  const rows = (db: DatabaseSync, table: string) =>
    db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Array<Record<string, unknown>>;

  it("removes each citation of another project's Session and changes nothing else", () => {
    const { f, crossing } = legacyWorld();
    const before = Object.fromEntries(
      ["knowledge", "sessions", "projects", "evidence"].map((table) => [table, rows(f.db, table)]),
    );
    // Migration 67 gives every existing Session the write stamp's start value, 0 (no backfill).
    // Migration 68 (#706) gives every existing Session no source (`checkout` NULL) and every project no grant to follow
    // worktrees (0): contract change of this test's expectation, naming the new columns' defaults; what it asserts, that
    // an upgrade changes nothing but the citations, is kept, and it now also covers 68's defaults on old rows.
    // Migration 70 gives every existing project no granted checkout (NULL), the same kind of change.
    // Migration 71 gives every existing Session no request fingerprint (NULL), the same kind of change.
    // Migration 77 gives every existing Session `content_seq` 0, the same kind of change.
    // Migration 93 gives every existing Session no first key (NULL), the same kind of change.
    // Migration 81 clears every existing Session's content time (#659): earlier versions wrote it for a link too, so it
    // is no evidence of when the content changed. A contract change of the same kind; every other column still compares.
    // Migrations 95 and 96 give every existing Knowledge item no hidden status (0) and every existing row one change
    // of this computer, the same kind of change.
    const vv = expect.stringMatching(/^\{"~[\w-]{11}":1\}$/);
    before.knowledge = before.knowledge!.map((row) => ({ ...row, status_overridden: 0, vv }));
    before.evidence = before.evidence!.map((row) => ({ ...row, vv }));
    before.sessions = before.sessions!.map((row) => ({
      ...row,
      vv,
      change_seq: 0,
      checkout: null,
      request_fingerprint: null,
      content_seq: 0,
      content_updated_at: null,
      first_idempotency_key: null,
    }));
    before.projects = before.projects!.map((row) => ({
      ...row,
      follow_worktrees: 0,
      git_checkout_root: null,
      walk_seq: expect.any(Number),
    }));
    f.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(f.db, { timeHashes: null });
    f.db.exec("COMMIT");
    const ids = new Set(crossing);
    for (const table of ["sessions", "projects", "evidence"]) expect(rows(f.db, table), table).toEqual(before[table]);
    const after = rows(f.db, "knowledge");
    // A cleared row differs in its citation and in the change stamp every update takes, nothing else.
    const withoutStamp = ({ change_seq: _stamp, ...row }: Record<string, unknown>) => row;
    expect(after.map(withoutStamp)).toEqual(
      before.knowledge!.map((row) => withoutStamp(ids.has(String(row.id)) ? { ...row, session_id: null } : row)),
    );
    expect(after.filter((row) => !ids.has(String(row.id)))).toEqual(
      before.knowledge!.filter((row) => !ids.has(String(row.id))),
    );
    const report = f.db.prepare("SELECT report FROM schema_migrations WHERE version = 61").get() as { report: string };
    expect(JSON.parse(report.report)).toEqual({ knowledgeSessionCleared: 4 });
  });

  it("lists the cleared items once under their own project in every scope", () => {
    const { f, beta, crossing } = legacyWorld();
    applySchemaMigrations(f.db, { timeHashes: null });
    for (const options of [{ projectId: beta.id }, {}])
      for (const pageSize of [3, 4, 180]) {
        const pages = pagesOf(f.store, { ...options, pageSize, maxEdges: 2 });
        const listed = pages.flatMap((page) =>
          page.nodes.filter((node) => node.kind === "knowledge").map((node) => node.id),
        );
        const edges = new Set(pages.flatMap((page) => page.edges.map((edge) => edge.id)));
        for (const id of crossing) {
          expect(
            listed.filter((node) => node === `knowledge:${id}`),
            `${pageSize}`,
          ).toHaveLength(1);
          expect(edges.has(`has-knowledge:project:${beta.id}:${id}`), `${pageSize}`).toBe(true);
        }
        expect(pages[0]!.totalNodesByKind?.knowledge).toBe(new Set(listed).size);
      }
  });

  it("refuses a new citation of another project's Session from any write", () => {
    const { f, beta, live, crossing } = legacyWorld();
    applySchemaMigrations(f.db, { timeHashes: null });
    expect(() => f.db.prepare("UPDATE knowledge SET session_id = ? WHERE id = ?").run(live, crossing[0]!)).toThrow(
      /knowledge cites a Session of another project/,
    );
    const template = f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(crossing[0]!) as Record<string, unknown>;
    const add = copyRows(f.db, "knowledge", template);
    expect(() => add({ id: "k-new", idempotency_key: "k-new", project_id: beta.id, session_id: live })).toThrow(
      /knowledge cites a Session of another project/,
    );
    // The Session that last confirmed it is a citation too (graph red team round 9 M1).
    expect(() =>
      f.db.prepare("UPDATE knowledge SET last_confirmed_session_id = ? WHERE id = ?").run(live, crossing[0]!),
    ).toThrow(/knowledge cites a Session of another project/);
    expect(() =>
      add({
        id: "k-lc",
        idempotency_key: "k-lc",
        project_id: beta.id,
        session_id: null,
        last_confirmed_session_id: "gone",
      }),
    ).toThrow(/knowledge cites a Session of another project/);
    // Its own project's Session, or none, is accepted.
    const betaSession = (f.db.prepare("SELECT id FROM sessions WHERE project_id = ?").get(beta.id) as { id: string })
      .id;
    f.db.prepare("UPDATE knowledge SET session_id = ? WHERE id = ?").run(betaSession, crossing[0]!);
    f.db.prepare("UPDATE knowledge SET last_confirmed_session_id = ? WHERE id = ?").run(betaSession, crossing[0]!);
    add({ id: "k-none", idempotency_key: "k-none", project_id: beta.id, session_id: null });
  });
});
