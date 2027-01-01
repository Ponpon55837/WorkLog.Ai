import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const roots: string[] = [];
const stores: WorkIntelligenceStore[] = [];

function seed() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 2, 11, 12));
  const root = makeTemporaryDirectory("wi-report-plan-");
  roots.push(root);
  const projectRoot = join(root, "orchard");
  mkdirSync(projectRoot);
  const databasePath = join(root, "fictional.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const project = store.addProject("Orchard", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < 30; index += 1) {
    vi.setSystemTime(Date.now() + 3_600_000);
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${index}`,
      title: `Fictional session ${index}`,
      summary: "Saved fictional work.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions:
          index % 3 === 0 ? [{ text: `Fictional decision ${index}`, origin: "agent_autonomous" as const }] : [],
        verification: [],
        nextSteps: [],
      },
      changedFiles: [],
      verification: { status: "passed" as const },
    });
    if (result.outcome !== "finalized") throw new Error("Expected fixture Session");
  }
  return { store, databasePath };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

describe("report decision queries", () => {
  it("keep session_decisions as the outer loop", () => {
    const { store, databasePath } = seed();

    const captured: Array<{ sql: string; params: unknown[] }> = [];
    const original = DatabaseSync.prototype.prepare;
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql: string) {
      const statement = original.call(this, sql);
      if (sql.includes("agent_autonomous") && sql.includes("session_decisions d")) {
        for (const method of ["get", "all"] as const) {
          const run = statement[method].bind(statement) as (...args: never[]) => unknown;
          (statement as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
            captured.push({ sql, params: args });
            return run(...(args as never[]));
          };
        }
      }
      return statement;
    });
    // The page: an Agent's report also reads the lists of decisions, which go by the period's Sessions.
    const report = store.getReportPage({ language: "zh-TW", period: "year", date: "2026-03-11" });
    vi.restoreAllMocks();
    expect("agentAutonomousDecisions" in report && report.agentAutonomousDecisions.total).toBeGreaterThan(0);

    const decisionQueries = captured.filter((entry) => entry.sql.includes("d.origin = 'agent_autonomous'"));
    expect(decisionQueries.length).toBeGreaterThanOrEqual(2);
    const check = new DatabaseSync(databasePath, { readOnly: true });
    try {
      for (const { sql, params } of decisionQueries) {
        const plan = (
          check.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as Array<{ detail: string }>
        ).map((row) => row.detail);
        // Of the two tables, the decisions come first: across projects the tracked projects' id list drives
        // (`perTrackedProject`), and each project's pending decisions are a seek before their Sessions.
        const first = plan.find((detail) => /^(SCAN|SEARCH) (d|s)\b/.test(detail));
        expect(first, plan.join("\n")).toMatch(/^(SCAN|SEARCH) d\b/);
        expect(plan.join("\n")).not.toMatch(/(SCAN|SEARCH) s\b[^\n]*completed_at/);
      }
    } finally {
      check.close();
    }
  });
});
