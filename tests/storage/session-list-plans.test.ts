import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DATABASE_SCHEMA } from "../../packages/storage/src/database-schema.js";
import { schemaMigrationSql } from "../../packages/storage/src/schema-migrations.js";
import { copyRows, fixture } from "../helpers/repro-fixture.js";

type Captured = { sql: string; parameters: unknown[] };

/** Runs `action` and returns every Sessions statement it executed, with the values it was bound to. */
function capture(db: DatabaseSync, action: () => void): Captured[] {
  const calls: Captured[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (!/FROM sessions s\b/.test(sql) || /^\s*EXPLAIN/.test(sql)) return statement;
    for (const method of ["all", "get"] as const) {
      const original = statement[method].bind(statement) as (...values: never[]) => unknown;
      (statement as unknown as Record<string, unknown>)[method] = (...values: never[]) => {
        calls.push({ sql, parameters: values });
        return original(...values);
      };
    }
    return statement;
  }) as typeof db.prepare;
  try {
    action();
  } finally {
    db.prepare = prepare;
  }
  return calls;
}

function plan(db: DatabaseSync, call: Captured): string {
  return (
    db.prepare(`EXPLAIN QUERY PLAN ${call.sql}`).all(...(call.parameters as never[])) as Array<{ detail: string }>
  )
    .map((row) => row.detail)
    .join("\n");
}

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

function checkPlans(f: ReturnType<typeof fixture>, big: { id: string }) {
  for (const [name, read] of Object.entries(reads(f, big))) {
    const calls = capture(f.db, () => read());
    expect(calls.length, name).toBeGreaterThan(0);
    for (const call of calls) {
      const detail = plan(f.db, call);
      const isCount = /COUNT\(\*\)/.test(call.sql);
      const label = `${name}${isCount ? " (total)" : ""}:\n${detail}`;
      expect(detail, label).not.toContain("TEMP B-TREE");
      expect(detail, label).toMatch(/USING (COVERING )?INDEX idx_sessions/);
      expect(detail, label).not.toMatch(/SCAN s\b(?! USING)/);
      // The exact total reads only the index: it never touches a Session row. A filter on a column outside the index
      // (the Agent) reads the rows it counts; exact totals become counters in Phase 3.
      if (isCount && !name.includes("one Agent")) expect(detail, label).toContain("COVERING INDEX idx_sessions");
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
    // The graph walk's two partial indexes are on columns the base schema does not have (`evidence.walk_seq`,
    // `voided_at`); migration 59 creates them, so every database at the latest schema has them. A squash of the
    // migrations must carry them into the base schema.
    const migrationIndexes = new Map([
      ["idx_knowledge_session_active", 59],
      ["idx_evidence_session_live", 59],
    ]);
    const { f } = seeded();
    const present = new Set(
      (f.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map(
        (row) => row.name,
      ),
    );
    for (const name of new Set(hinted)) {
      const version = migrationIndexes.get(name);
      if (version === undefined) {
        expect(DATABASE_SCHEMA, name).toMatch(new RegExp(`CREATE (UNIQUE )?INDEX IF NOT EXISTS ${name} ON`));
        continue;
      }
      expect(schemaMigrationSql(version, f.db), name).toMatch(new RegExp(`CREATE INDEX ${name} ON`));
      expect(present.has(name), name).toBe(true);
    }
  });

  it("reads one commit over every project through the commit index, not the completion-index hint", () => {
    const { f } = seeded();
    for (const state of ["fresh", "analyzed"]) {
      if (state === "analyzed") f.db.exec("ANALYZE");
      const calls = capture(f.db, () =>
        f.store.listSessionsByCursor({ trackedOnly: true, commitSha: "abcdef1" }, { limit: 20 }),
      );
      expect(calls.length, state).toBeGreaterThan(0);
      for (const call of calls) {
        const detail = plan(f.db, call);
        expect(detail, state).toContain("idx_sessions_commit_sha");
        expect(detail, state).not.toContain("idx_sessions_completed");
      }
    }
  });

  it("seek an index with no sort step, then keep doing so after ANALYZE", () => {
    const { f, big } = seeded();
    checkPlans(f, big);
    f.db.exec("ANALYZE");
    checkPlans(f, big);
  });

  it("order a live project page by the index that ends in the id, so the cursor seek and the sort share it", () => {
    const { f, big } = seeded();
    for (const state of ["fresh", "analyzed"]) {
      if (state === "analyzed") f.db.exec("ANALYZE");
      const [call] = capture(f.db, () =>
        f.store.listSessionsByCursor({ projectId: big.id, trackedOnly: true }, { limit: 20 }),
      );
      expect(plan(f.db, call!), state).toMatch(/idx_sessions_project_voided_completed/);
    }
  });
});
