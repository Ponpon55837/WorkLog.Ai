import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function setup() {
  const root = makeTemporaryDirectory("work-intelligence-prune-");
  tempDirs.push(root);
  const databasePath = join(root, "test.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const project = store.addProject("Prune fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "prune-base",
    title: "Base",
    summary: "Base summary",
    workSummary: { outcomes: ["原始成果"], scope: [], decisions: [], verification: [], nextSteps: [] },
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized") {
    throw new Error("Expected a finalized Session.");
  }
  const input = (key: string, outcome: string) => ({
    sessionId: finalized.session.id,
    idempotencyKey: key,
    mode: "patch" as const,
    workSummary: { outcomes: [outcome] },
  });
  const ageRow = (key: string, createdAt: string) => {
    const db = new DatabaseSync(databasePath);
    db.prepare("UPDATE session_work_summary_updates SET created_at = ? WHERE idempotency_key = ?").run(createdAt, key);
    db.close();
  };
  const readRow = (key: string) => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    const row = db.prepare("SELECT * FROM session_work_summary_updates WHERE idempotency_key = ?").get(key) as Record<
      string,
      string
    >;
    db.close();
    return row;
  };
  return { store, input, ageRow, readRow, databasePath };
}

describe("work summary update history prune", () => {
  it("empties only rows older than the retention window and keeps the request", () => {
    const { store, input, ageRow, readRow, databasePath } = setup();
    store.updateSessionWorkSummary(input("old-key", "舊更新"), "web");
    store.updateSessionWorkSummary(input("new-key", "新更新"), "web");
    ageRow("old-key", "2030-01-01T00:00:00.000Z");
    ageRow("new-key", "2030-01-09T00:00:00.000Z");

    // A row written now keeps the request (as its print, #675) and no copy of the work summary at any age, so the
    // prune has only rows from before to empty.
    for (const key of ["old-key", "new-key"]) {
      const row = readRow(key);
      expect(row.previous_work_summary_json).toBe("{}");
      expect(row.resulting_work_summary_json).toBe("{}");
      expect(row.work_summary_json).toContain("fingerprint");
      expect(JSON.stringify(row)).not.toMatch(/舊更新|新更新/);
    }
    expect(store.pruneWorkSummaryUpdateHistory(new Date("2030-01-10T00:00:00.000Z"))).toBe(0);

    // Rows from before, which hold copies: only those older than the window are emptied, and the request stays.
    const legacy = (key: string) => {
      const db = new DatabaseSync(databasePath);
      db.prepare(
        `UPDATE session_work_summary_updates
         SET work_summary_json = ?, previous_work_summary_json = '{"outcomes":["前"]}', resulting_work_summary_json = ?
         WHERE idempotency_key = ?`,
      ).run(JSON.stringify({ outcomes: [key] }), JSON.stringify({ outcomes: ["前", key] }), key);
      db.close();
    };
    legacy("old-key");
    legacy("new-key");
    expect(store.pruneWorkSummaryUpdateHistory(new Date("2030-01-10T00:00:00.000Z"))).toBe(1);
    const old = readRow("old-key");
    expect(old.previous_work_summary_json).toBe("{}");
    expect(old.resulting_work_summary_json).toBe("{}");
    expect(old.work_summary_json).toContain("old-key");
    expect(readRow("new-key").resulting_work_summary_json).toContain("new-key");
    expect(store.pruneWorkSummaryUpdateHistory(new Date("2030-01-10T00:00:00.000Z"))).toBe(0);
  });

  it("gives up at once while another connection holds the write lock", () => {
    const { store, databasePath } = setup();
    const holder = new DatabaseSync(databasePath);
    holder.exec("BEGIN IMMEDIATE");
    try {
      const started = performance.now();
      expect(() => store.pruneWorkSummaryUpdateHistory()).toThrow("locked");
      // The connection's own wait is five seconds.
      expect(performance.now() - started).toBeLessThan(2_500);
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    expect(store.pruneWorkSummaryUpdateHistory()).toBe(0);
  });

  it("replays a pruned key from the current work summary and still detects conflicts", () => {
    const { store, input, ageRow } = setup();
    store.updateSessionWorkSummary(input("old-key", "舊更新"), "web");
    ageRow("old-key", "2030-01-01T00:00:00.000Z");
    store.pruneWorkSummaryUpdateHistory(new Date("2030-01-10T00:00:00.000Z"));

    const replay = store.updateSessionWorkSummary(input("old-key", "舊更新"), "web");
    expect(replay).toMatchObject({
      outcome: "work_summary_updated",
      duplicate: true,
      appliedWorkSummary: { outcomes: expect.arrayContaining(["舊更新"]) },
    });
    expect(replay).not.toHaveProperty("previousWorkSummary");

    expect(store.updateSessionWorkSummary(input("old-key", "不同內容"), "web")).toMatchObject({
      outcome: "work_summary_update_idempotency_conflict",
    });
  });
});
