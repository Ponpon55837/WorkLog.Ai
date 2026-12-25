import { describe, expect, it } from "vitest";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

const SESSIONS = 600;
const AUDIT_ROWS = 2_000;

/**
 * Many rows, few clients: `claude-code` and `codex` have live Sessions of a tracked project; `ghost` has only voided
 * Sessions; `paused-only` only Sessions of a paused project. In the audit, `outside` read with no project, and
 * `paused-reader` only in the paused project.
 */
function seeded(): Fixture {
  const f = fixture();
  const owner = f.project("clients");
  const paused = f.project("paused");
  const first = f.finalize(owner, "client-0", { completedAt: at(0), files: ["src/a.ts"] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(first) as Record<string, unknown>;
  const addSession = copyRows(f.db, "sessions", template);
  const addRead = copyRows(f.db, "agent_read_audit", {
    id: "",
    created_at: at(0),
    tool: "work_recall",
    agent_client: null,
    project_id: null,
    outcome: "ok",
  });
  f.db.exec("BEGIN");
  for (let index = 1; index <= SESSIONS; index += 1) {
    const client = index % 3 === 0 ? "codex" : "claude-code";
    addSession({
      id: `s-${index}`,
      idempotency_key: `client-${index}`,
      agent_client: index === SESSIONS ? "ghost" : index === SESSIONS - 1 ? "paused-only" : client,
      project_id: index === SESSIONS - 1 ? paused.id : owner.id,
      voided_at: index === SESSIONS ? at(1) : null,
    });
  }
  for (let index = 0; index < AUDIT_ROWS; index += 1) {
    addRead({
      id: `r-${index}`,
      agent_client: index === 0 ? "outside" : index === 1 ? "paused-reader" : index % 2 ? "claude-code" : "codex",
      project_id: index === 0 ? null : index === 1 ? paused.id : owner.id,
    });
  }
  f.db.exec("COMMIT");
  f.store.updateProject(paused.id, { status: "paused" });
  return f;
}

describe("Agent filter options by a loose index scan", () => {
  it("lists the clients of live tracked Sessions and of the audit, reading index seeks, not the rows", () => {
    const f = seeded();
    const sessions = withReadProbe(f.db, () => f.store.listSessionAgentClients());
    expect(sessions.value).toEqual(["claude-code", "codex"]);
    const reads = withReadProbe(f.db, () => f.store.listAgentReads({ page: 1, pageSize: 1 }));
    expect(reads.value.agents).toEqual(["claude-code", "codex", "outside"]);
    // Same answer as reading every row.
    const everyRow = f.db
      .prepare(
        `SELECT DISTINCT s.agent_client AS value FROM sessions s JOIN projects p ON p.id = s.project_id
         WHERE s.agent_client IS NOT NULL AND s.voided_at IS NULL AND p.status = 'tracked' ORDER BY 1`,
      )
      .all()
      .map((row) => (row as { value: string }).value);
    expect(sessions.value).toEqual(everyRow);
    // One seek per client and per client-project pair, plus the project list: never the 600 Sessions.
    expect(sessions.totals.rows).toBeLessThanOrEqual(20);
    const scans = sessions.totals.unbounded.filter((read) => !/FROM projects/.test(read.sql));
    expect(scans).toEqual([]);
    // Every client and project step is a seek on its index (the audit read also pages and counts; those are its own).
    const seeks = [
      ...[...sessions.totals.bySql.keys()].map((read) => [read, "idx_sessions_agent_client_project"] as const),
      ...[...reads.totals.bySql.keys()].map((read) => [read, "idx_agent_read_audit_client_project"] as const),
    ].filter(([read]) => /agent_client = \?|agent_client > \?|agent_client IS NOT NULL\s*$/.test(read));
    expect(seeks.length).toBeGreaterThanOrEqual(8);
    for (const [read, index] of seeks) {
      const plan = (f.db.prepare(`EXPLAIN QUERY PLAN ${read}`).all() as Array<{ detail: string }>).map(
        (step) => step.detail,
      );
      expect(plan.join("; "), read).toMatch(new RegExp(`^SEARCH \\w+ USING COVERING INDEX ${index}`));
    }
  });

  it("adds the two indexes on upgrade from schema 50", () => {
    const f = fixture();
    const indexes = () =>
      (
        f.db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE '%client_project'")
          .all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
    undoMigrationsAfter(f.db, 50);
    expect(indexes()).toEqual([]);
    f.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(f.db, { timeHashes: null, attentionChoices: null });
    f.db.exec("COMMIT");
    expect(indexes().sort()).toEqual(["idx_agent_read_audit_client_project", "idx_sessions_agent_client_project"]);
  });
});
