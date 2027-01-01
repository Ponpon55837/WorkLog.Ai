import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import type { SessionListQuery } from "../../packages/storage/src/session-repository.js";
import { buildProjections } from "../helpers/build-projections.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { capture, planFacts } from "../helpers/query-plan.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { mulberry32 } from "../helpers/graph-world.js";
import { idsFrom } from "../helpers/seeded-ids.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../helpers/seeded-ids.js")).seededIds(await original()));

// `openItems: "only"` against a truth of its own: the stored rows of three tables, tested one by one and sorted here.

type Query = Omit<SessionListQuery, "page" | "pageSize" | "limit">;
type Row = Record<string, string | number | null>;

const AGENTS = ["codex", "claude-code"];
const WORDS = ["apple", "pear"];
const dayOf = (index: number) => new Date(Date.UTC(2026, 0, 1 + index)).toISOString();

function randomOf(seed: number): (below: number) => number {
  let state = (seed + 1) * 2_654_435_761;
  return (below) => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 0x9e3779b9) >>> 0;
    return (state >>> 8) % below;
  };
}

/** The ids the list has to answer, newest first. */
function expected(db: DatabaseSync, query: Query): string[] {
  const all = (table: string) => db.prepare(`SELECT * FROM ${table}`).all() as Row[];
  const open = new Set(
    all("outstanding_items").flatMap((item) => (item.status === "pending" ? [item.source_session_id] : [])),
  );
  const tracked = new Set(all("projects").flatMap((project) => (project.status === "tracked" ? [project.id] : [])));
  const { voided = "exclude" } = query;
  return all("sessions")
    .filter((row) => tracked.has(row.project_id!) && row.voided_at === null && voided !== "only" && open.has(row.id!))
    .filter((row) => !query.projectId || row.project_id === query.projectId)
    .filter((row) => !query.agentClient || row.agent_client === query.agentClient)
    .filter((row) => !query.verification || JSON.parse(String(row.verification_json)).status === query.verification)
    .filter((row) => !query.query || String(row.title).includes(query.query))
    .filter((row) => !query.commitSha || String(row.commit_sha).startsWith(query.commitSha))
    .filter((row) => !query.from || String(row.completed_at).slice(0, 10) >= query.from)
    .filter((row) => !query.to || String(row.completed_at).slice(0, 10) <= query.to)
    .sort((a, b) =>
      a.completed_at === b.completed_at
        ? Number(b.walk_seq) - Number(a.walk_seq)
        : String(a.completed_at) < String(b.completed_at)
          ? 1
          : -1,
    )
    .map((row) => String(row.id));
}

function byPageNumber({ store }: Fixture, query: Query, pageSize: number): { ids: string[]; totals: number[] } {
  const ids: string[] = [];
  const totals: number[] = [];
  for (let page = 1; ; page += 1) {
    const answer = store.listSessionsPage({ ...query, page, pageSize });
    if (!("pageInfo" in answer)) throw new Error("Expected a page.");
    totals.push(answer.pageInfo.total);
    ids.push(...answer.items.map((item) => item.id));
    if (page * pageSize >= answer.pageInfo.total) return { ids, totals };
  }
}

function byCursor(read: (cursor: string | undefined) => { outcome: string }): { ids: string[]; pages: number } {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let pages = 1; ; pages += 1) {
    const answer = read(cursor) as {
      outcome: string;
      items: Array<{ id: string }>;
      completeness: { nextCursor?: string };
    };
    expect(answer.outcome).toBe("sessions");
    ids.push(...answer.items.map((item) => item.id));
    cursor = answer.completeness.nextCursor;
    if (cursor === undefined) return { ids, pages };
  }
}

/** Every reader of the list gives the rows of the truth, and the numbers it gives are theirs. */
function expectEveryReader(f: Fixture, query: Query, pageSize: number, label: string): string[] {
  const truth = expected(f.db, query);
  const filter = { ...query, openItems: "only", trackedOnly: true } as const;
  if (!query.commitSha) {
    const paged = byPageNumber(f, filter, pageSize);
    expect(paged.ids, `${label}: page numbers`).toEqual(truth);
    expect([...new Set(paged.totals)], `${label}: total`).toEqual([truth.length]);
  }
  const cursor = byCursor((at) => f.store.listSessionsByCursor(filter, { cursor: at, limit: pageSize }));
  expect(cursor.ids, `${label}: cursor`).toEqual(truth);
  const paused = f.store.listProjects().some(({ id, status }) => id === query.projectId && status !== "tracked");
  // Of a project that is not tracked the Agent's list says so (`skipped`) instead of answering with none.
  if (!query.agentClient && !query.verification && !paused) {
    const { query: q, projectId, from, to, voided, commitSha } = query;
    const input = { q, projectId, from, to, voided, commitSha, openItems: "only" } as const;
    const agent = byCursor((at) => f.store.listSessionsForAgent({ ...input, cursor: at, limit: pageSize }));
    expect(agent.ids, `${label}: the Agent's list`).toEqual(truth);
  }
  const { from, to, ...undated } = filter;
  if (!from && !to) {
    const newest = f.store.listSessions({ ...undated, limit: 200 });
    expect(
      newest.map((session) => session.id),
      `${label}: newest`,
    ).toEqual(truth.slice(0, 200));
    const walked = f.store.walkSessionIds(undated, { limit: 1_000 });
    expect("sessionIds" in walked && [...walked.sessionIds].sort(), `${label}: walk`).toEqual([...truth].sort());
  }
  if (!query.commitSha) {
    const ids = (f.db.prepare("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: string }>).map(
      (row) => row.id,
    );
    for (const id of ids.slice(0, 8)) {
      const at = truth.indexOf(id);
      const adjacent = f.store.getAdjacentSessions({ ...filter, sessionId: id });
      if (at < 0) expect(["not_found", "skipped"], `${label}: ${id}`).toContain(adjacent.outcome);
      else
        expect(adjacent, `${label}: ${id}`).toEqual({
          outcome: "adjacent",
          previousId: truth[at - 1] ?? null,
          nextId: truth[at + 1] ?? null,
          position: at + 1,
          total: truth.length,
        });
    }
  }
  return truth;
}

/** Live Sessions of one project, and an unfinished item of each whose index `open` names, written as rows. */
function many(f: Fixture, count: number, open: (index: number) => boolean, agent = (_index: number) => "codex") {
  const project = f.project("many");
  const seed = f.finalize(project, "seed", { completedAt: dayOf(-400), files: [], nextSteps: ["Seed step"] });
  const session = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(seed) as Row;
  const item = f.db.prepare("SELECT * FROM outstanding_items WHERE source_session_id = ?").get(seed) as Row;
  f.store.updateOutstandingItemStatus(String(item.id), "completed", "web");
  const addSession = copyRows(f.db, "sessions", session);
  const addItem = copyRows(f.db, "outstanding_items", { ...item, status: "pending" });
  f.db.exec("BEGIN");
  for (let index = 0; index < count; index += 1) {
    const id = `many-${String(index).padStart(5, "0")}`;
    const completed_at = new Date(Date.UTC(2026, 0, 1) - index * 60_000).toISOString();
    addSession({ id, idempotency_key: id, external_session_id: null, completed_at, agent_client: agent(index) });
    if (open(index)) addItem({ id: `item-${id}`, source_session_id: id });
  }
  f.db.exec("COMMIT");
  return project;
}

describe("the Sessions with a next step still open", () => {
  it("are those the stored rows say, through every reader and with every other filter", { timeout: 180_000 }, () => {
    const matched = new Map<string, number>();
    for (let seed = 0; seed < 6; seed += 1) {
      const next = randomOf(seed);
      idsFrom(mulberry32(seed));
      const f = fixture();
      const projects = ["one", "two", "paused"].map((name) => f.project(name));
      const sessions: string[] = [];
      for (let step = 0; step < 60; step += 1) {
        const items = f.db.prepare("SELECT id, status FROM outstanding_items").all() as Array<{
          id: string;
          status: string;
        }>;
        const session = sessions[next(Math.max(sessions.length, 1))];
        const item = items[next(Math.max(items.length, 1))];
        const action = next(8);
        if (action < 4 || !session || !item) {
          const project = projects[next(3)]!;
          const own = (
            f.db
              .prepare("SELECT id FROM outstanding_items WHERE project_id = ? AND status = 'pending' ORDER BY id")
              .all(project.id) as Array<{ id: string }>
          ).map(({ id }) => id);
          const saved = f.store.finalizeSession(
            {
              projectRoot: project.root,
              idempotencyKey: `step-${step}`,
              title: `${WORDS[next(2)]} ${step}`,
              summary: "Synthetic.",
              completedAt: dayOf(next(9)),
              git: { commitSha: `${next(2) ? "abc1230" : "def4560"}${step}`.padEnd(40, "0") },
              changedFiles: [],
              verification: { status: next(2) ? "passed" : "failed" },
              workSummary: {
                ...{ outcomes: ["Done"], scope: [], verification: [] },
                // The other open record a Session can have, which is not a next step.
                decisions: next(2) ? [{ text: `Decision ${step}`, origin: "agent_autonomous" as const }] : [],
                nextSteps: Array.from({ length: next(3) }, (_, index) => `Step ${step}.${index}`),
              },
              // Closed by the later work itself.
              ...(own.length > 0 && next(3) === 0 ? { resolvedOutstandingItemIds: [own[next(own.length)]!] } : {}),
            },
            { agentClient: AGENTS[next(2)]! },
          );
          if (saved.outcome !== "finalized") throw new Error(`Could not finalize: ${saved.outcome}.`);
          sessions.push(saved.session.id);
        } else if (action < 6) {
          f.store.updateOutstandingItemStatus(
            item.id,
            (["pending", "completed", "not_needed"] as const)[next(3)]!,
            "web",
          );
        } else {
          f.store.setSessionVoid({ sessionId: session, voided: next(3) > 0, reason: "Synthetic." });
        }
      }
      f.store.updateProject(projects[2]!.id, { status: "paused" });
      for (let round = 0; round < 20; round += 1) {
        const query: Query = {
          ...(next(3) === 0 ? { projectId: projects[next(3)]!.id } : {}),
          ...(next(4) === 0 ? { agentClient: AGENTS[next(2)]! } : {}),
          ...(next(4) === 0 ? { verification: next(2) ? "passed" : "failed" } : {}),
          ...(next(4) === 0 ? { query: WORDS[next(2)]! } : {}),
          ...(next(3) === 0 ? { from: dayOf(next(5)).slice(0, 10), to: dayOf(4 + next(5)).slice(0, 10) } : {}),
          ...(next(4) === 0 ? { voided: (["include", "only"] as const)[next(2)]! } : {}),
          ...(next(6) === 0 ? { commitSha: "abc1230" } : {}),
        };
        // The Agent's list refuses a prefix of several commits; the filter below it is read by the other readers.
        if (query.commitSha) query.agentClient = AGENTS[next(2)]!;
        const truth = expectEveryReader(f, query, 1 + next(6), `seed ${seed}, ${JSON.stringify(query)}`);
        for (const name of ["any", ...Object.keys(query)])
          matched.set(name, (matched.get(name) ?? 0) + (truth.length > 1 ? 1 : 0));
      }
    }
    // Each filter was held to answers of more than one Session, not to empty ones alone.
    for (const name of ["any", "projectId", "agentClient", "verification", "query", "from", "voided", "commitSha"])
      expect(matched.get(name), name).toBeGreaterThan(3);
  });

  it("page the same at none, one, and one more than a page", () => {
    for (const count of [0, 1, 11]) {
      const f = fixture();
      const project = many(f, 30, (index) => index % 2 === 0 && index / 2 < count);
      for (const query of [{}, { projectId: project.id }])
        expect(expectEveryReader(f, query, 10, `${count} open`)).toHaveLength(count);
    }
  });

  it("find the one that matches behind 2,000 that do not, on the first page", () => {
    const f = fixture();
    const project = many(f, 2_001, (index) => index === 2_000);
    for (const query of [{}, { projectId: project.id }, { verification: "passed" }] as const) {
      expect(expectEveryReader(f, query, 10, "2,001 Sessions")).toEqual(["many-02000"]);
      const filter = { ...query, openItems: "only", trackedOnly: true } as const;
      expect(byCursor((cursor) => f.store.listSessionsByCursor(filter, { cursor, limit: 10 })).pages).toBe(1);
    }
  });

  it("reach the one of an Agent behind 2,000 open ones of another by going on after an empty page", () => {
    const f = fixture();
    many(
      f,
      2_001,
      () => true,
      (index) => (index === 2_000 ? "claude-code" : "codex"),
    );
    expect(expectEveryReader(f, { agentClient: "claude-code" }, 10, "2,001 open")).toEqual(["many-02000"]);
    const filter = { openItems: "only", trackedOnly: true, agentClient: "claude-code" } as const;
    const first = f.store.listSessionsByCursor(filter, { limit: 10 });
    expect(first).toMatchObject({ items: [], completeness: { state: "partial", reason: "work_budget" } });
  });

  it("are counted and paged from their index alone, whatever the Sessions without one", () => {
    const f = fixture();
    const project = many(f, 600, (index) => index % 100 === 0);
    for (const scope of [{ projectId: project.id }, {}]) {
      const filter = { ...scope, openItems: "only", trackedOnly: true } as const;
      const calls = capture(f.db, /open_sessions/, () => {
        f.store.listSessionsPage({ ...filter, page: 1, pageSize: 5 });
        f.store.listSessionsByCursor(filter, { limit: 5 });
      });
      expect(calls).toHaveLength(3);
      for (const call of calls) {
        const plan = planFacts(f.db, call);
        const open = plan.ranges.filter((range) => range.index === "idx_open_sessions_order");
        expect(open.length, plan.detail).toBeGreaterThan(0);
        for (const range of open) expect(range.columns).toEqual(expect.arrayContaining(["kind", "project_id"]));
        expect(plan.fullSort, plan.detail).toBe(false);
        // A Session is read by its key when it is listed, never to find or count one.
        expect(plan.detail).not.toContain("idx_sessions_project");
        if (call.sql.includes("COUNT(*)")) expect(plan.detail).not.toContain("ux_sessions_walk_seq");
      }
    }
  });

  it("bind their cursor to the filter", () => {
    const f = fixture();
    many(f, 6, () => true);
    const page = f.store.listSessionsByCursor({ openItems: "only", trackedOnly: true }, { limit: 2 });
    if (page.outcome !== "sessions" || !("nextCursor" in page.completeness)) throw new Error("Expected a cursor.");
    const cursor = page.completeness.nextCursor;
    expect(f.store.listSessionsByCursor({ trackedOnly: true }, { cursor, limit: 2 }).outcome).toBe("invalid_cursor");
  });

  it("are found in data written before the open ones were kept (migration 86)", () => {
    const f = fixture();
    const project = many(f, 20, (index) => index % 3 === 0);
    const before = expectEveryReader(f, { projectId: project.id }, 3, "as written");
    undoMigrationsAfter(f.db, 85);
    expect(f.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'open_sessions'").get()).toBeUndefined();
    f.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(f.db, { timeHashes: null });
    f.db.exec("COMMIT");
    buildProjections(f.store);
    expect(expectEveryReader(f, { projectId: project.id }, 3, "upgraded")).toEqual(before);
    expect(before).toHaveLength(7);
  });
});
