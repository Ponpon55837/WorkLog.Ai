import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DATABASE_SCHEMA } from "../../packages/storage/src/database-schema.js";
import { capture, expectBoundedPlan, inBothStatStates, planFacts, type StatState } from "../helpers/query-plan.js";
import { copyRows, fixture } from "../helpers/repro-fixture.js";

const SESSIONS = /FROM sessions s\b/;

function seeded() {
  const f = fixture();
  const big = f.project("big");
  const small = f.project("small");
  f.finalize(big, "seed-big", { completedAt: "2026-01-01T00:00:00.000Z", files: ["src/a.ts"] });
  f.finalize(small, "seed-small", { completedAt: "2026-01-01T00:00:00.000Z", files: ["src/a.ts"] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE idempotency_key = 'seed-big'").get() as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "sessions", template);
  f.db.exec("BEGIN");
  for (let index = 0; index < 1200; index += 1) {
    const stamp = new Date(Date.UTC(2026, 0, 2) + index * 60_000).toISOString();
    const project = index % 12 === 0 ? small : big;
    add({
      id: `rs-${String(index).padStart(5, "0")}`,
      project_id: project.id,
      idempotency_key: `rs-${index}`,
      external_session_id: null,
      completed_at: stamp,
      created_at: stamp,
      updated_at: stamp,
      commit_sha: index === 7 ? "abcdef1234567" : null,
      agent_client: index % 40 === 0 ? "rare-agent" : "codex",
      // A share of voided rows, so the live-only index is not the whole table.
      voided_at: index % 10 === 3 ? stamp : null,
    });
  }
  f.db.exec("COMMIT");
  return { f, big, small };
}

/** Each read the Sessions list performs, as a function of the fixture, with the access it must use. */
function reads(f: ReturnType<typeof fixture>, big: { id: string }) {
  const cursorOf = (options: Record<string, unknown>) => {
    const first = f.store.listSessionsByCursor(options, { limit: 20 });
    if (first.outcome !== "sessions" || first.completeness.state !== "partial") throw new Error("Expected a cursor.");
    return (first.completeness as { nextCursor: string }).nextCursor;
  };
  const scoped = { projectId: big.id, trackedOnly: true };
  const everything = { trackedOnly: true };
  const scopedCursor = cursorOf(scoped);
  const everythingCursor = cursorOf(everything);
  return {
    "cursor, first page, one project": () => f.store.listSessionsByCursor(scoped, { limit: 20 }),
    "cursor, later page, one project": () => f.store.listSessionsByCursor(scoped, { cursor: scopedCursor, limit: 20 }),
    "cursor, first page, all projects": () => f.store.listSessionsByCursor(everything, { limit: 20 }),
    "cursor, later page, all projects": () =>
      f.store.listSessionsByCursor(everything, { cursor: everythingCursor, limit: 20 }),
    "cursor, date range": () =>
      f.store.listSessionsByCursor({ ...scoped, from: "2026-01-02", to: "2026-01-03" }, { limit: 20 }),
    // Narrow filters over every project keep the completion-index hint: without it the planner skip-scans the
    // project-first index and sorts every live Session (measured), so the hint is never worse. A rare value still walks
    // the index to its end; the scale bench lists those shapes as known growth violations.
    "cursor, all projects, voided only": () =>
      f.store.listSessionsByCursor({ ...everything, voided: "only" }, { limit: 20 }),
    "cursor, all projects, one Agent": () =>
      f.store.listSessionsByCursor({ ...everything, agentClient: "rare-agent" }, { limit: 20 }),
    "cursor, all projects, text": () => f.store.listSessionsByCursor({ ...everything, query: "seed" }, { limit: 20 }),
    "page numbers, all projects, one Agent": () =>
      f.store.listSessionsPage({ ...everything, agentClient: "rare-agent", page: 1, pageSize: 20 }),
    "page numbers, one project": () => f.store.listSessionsPage({ ...scoped, page: 3, pageSize: 20 }),
    "page numbers, all projects": () => f.store.listSessionsPage({ ...everything, page: 3, pageSize: 20 }),
  };
}

const PROJECT_PAGE = /^idx_sessions_project_voided_completed$/;
/**
 * The seek each read's page (and exact total) must make, by the columns it bounds; undefined for a read that walks the
 * completion index under its LIMIT and seeks nothing. A date range may use either project index: without statistics
 * the planner picks (project_id, completed_at, walk_seq), after ANALYZE (project_id, voided_at, completed_at, ...).
 */
const SEEKS: Record<
  string,
  { page?: { index: RegExp; columns: string[] }; total?: { index: RegExp; columns: string[] } }
> = {
  "cursor, first page, one project": { page: { index: PROJECT_PAGE, columns: ["project_id"] } },
  "cursor, later page, one project": {
    page: { index: PROJECT_PAGE, columns: ["project_id", "completed_at", "walk_seq"] },
  },
  "cursor, first page, all projects": {},
  "cursor, later page, all projects": {
    page: { index: /^idx_sessions_completed$/, columns: ["completed_at", "walk_seq"] },
  },
  "cursor, date range": { page: { index: /^idx_sessions_project_/, columns: ["project_id", "completed_at"] } },
  "cursor, all projects, voided only": {},
  "cursor, all projects, one Agent": {},
  "cursor, all projects, text": {},
  "page numbers, all projects, one Agent": {
    total: { index: /^idx_sessions_agent_client_project$/, columns: ["agent_client"] },
  },
  "page numbers, one project": {
    page: { index: PROJECT_PAGE, columns: ["project_id"] },
    total: { index: PROJECT_PAGE, columns: ["project_id"] },
  },
  "page numbers, all projects": { total: { index: PROJECT_PAGE, columns: ["project_id"] } },
};

function checkPlans(f: ReturnType<typeof fixture>, big: { id: string }, state: StatState) {
  for (const [name, read] of Object.entries(reads(f, big))) {
    const calls = capture(f.db, SESSIONS, () => read());
    expect(calls.length, name).toBeGreaterThan(0);
    for (const call of calls) {
      const isCount = /COUNT\(\*\)/.test(call.sql);
      const label = `${name}${isCount ? " (total)" : ""}, ${state}`;
      const facts = expectBoundedPlan(f.db, call, SEEKS[name]?.[isCount ? "total" : "page"], label);
      expect(facts.detail, label).toMatch(/USING (COVERING )?INDEX idx_sessions/);
      // The exact total reads only the index: it never touches a Session row. A filter on a column outside the index
      // (the Agent) reads the rows it counts; exact totals become counters in Phase 3.
      if (isCount && !name.includes("one Agent")) expect(facts.detail, label).toContain("COVERING INDEX idx_sessions");
    }
  }
}

const storageSource = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "packages", "storage", "src");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

describe("Sessions list query plans", () => {
  it("hints only indexes that the base schema creates, so a fresh or squashed database always has them", () => {
    const hinted = sourceFiles(storageSource).flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/INDEXED BY (\w+)/g)].map((match) => match[1] as string),
    );
    expect(hinted.length).toBeGreaterThan(0);
    for (const name of new Set(hinted)) {
      expect(DATABASE_SCHEMA, name).toMatch(new RegExp(`CREATE (UNIQUE )?INDEX IF NOT EXISTS ${name} ON`));
    }
  });

  it("reads one commit over every project through the commit index, not the completion-index hint", () => {
    const { f } = seeded();
    inBothStatStates(f.db, (state) => {
      const calls = capture(f.db, SESSIONS, () =>
        f.store.listSessionsByCursor({ trackedOnly: true, commitSha: "abcdef1" }, { limit: 20 }),
      );
      expect(calls.length, state).toBeGreaterThan(0);
      for (const call of calls) {
        // One commit's Sessions are few, so sorting them is bounded by the seek; the hint must not walk every Session.
        const facts = planFacts(f.db, call);
        expect(facts.ranges, `${state}\n${facts.detail}`).toContainEqual(
          expect.objectContaining({
            index: "idx_sessions_commit_sha",
            columns: expect.arrayContaining(["commit_sha"]),
          }),
        );
        expect(facts.detail, state).not.toContain("idx_sessions_completed");
      }
    });
  });

  it("seek the expected index range with no sort step, without statistics and after ANALYZE", () => {
    const { f, big } = seeded();
    inBothStatStates(f.db, (state) => checkPlans(f, big, state));
  });

  it("order a live project page by the index that ends in the id, so the cursor seek and the sort share it", () => {
    const { f, big } = seeded();
    inBothStatStates(f.db, (state) => {
      const [call] = capture(f.db, SESSIONS, () =>
        f.store.listSessionsByCursor({ projectId: big.id, trackedOnly: true }, { limit: 20 }),
      );
      expectBoundedPlan(f.db, call!, { index: PROJECT_PAGE, columns: ["project_id", "voided_at"] }, state);
    });
  });
});
