import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { GraphResult } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { capture, explain } from "../helpers/query-plan.js";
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
  const knowledge = f.store.recordKnowledge({
    projectRoot: owner.root,
    idempotencyKey: "rich-template",
    kind: "gotcha",
    title: "Template",
    body: "Template body.",
  });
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
      f.db.exec("ANALYZE");
    },
  };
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
      const result = f.store.recordKnowledge({
        projectRoot: owner.root,
        idempotencyKey: `orphan-${index}`,
        kind: "gotcha",
        title: `Orphan ${index}`,
        body: "Without a Session.",
      });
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
});

describe("the indexes migration 59 keeps", () => {
  it("still serve the readers that read a Session's Knowledge and Evidence of every status", () => {
    const { f, owner, ids } = rich(4);
    f.db.exec("ANALYZE");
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
    applySchemaMigrations(f.db);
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
  it("is refused when the Session belongs to another project, so the walk never meets one", () => {
    const f = fixture();
    const alpha = f.project("alpha");
    const beta = f.project("beta");
    const alphaSession = f.finalize(alpha, "a-0", { completedAt: at(1), files: [] });
    const result = f.store.recordKnowledge({
      projectRoot: beta.root,
      idempotencyKey: "cross",
      kind: "gotcha",
      title: "Cross",
      body: "Cites another project's Session.",
      sessionId: alphaSession,
    });
    expect(result).toEqual({ outcome: "not_found", sessionId: alphaSession });
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM knowledge WHERE session_id = ?").get(alphaSession)).toEqual({
      count: 0,
    });
    // Every write and import path keeps the two projects equal; the database holds no row that breaks it.
    expect(
      f.db
        .prepare(
          "SELECT COUNT(*) AS count FROM knowledge k JOIN sessions s ON s.id = k.session_id WHERE s.project_id <> k.project_id",
        )
        .get(),
    ).toEqual({ count: 0 });
  });
});
