import { mkdtempSync, rmSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { coldReadBytes } from "../helpers/cold-read-bytes.js";
import { capture, explain, type Captured } from "../helpers/query-plan.js";

// #659 mcp-a round 5 (advice-p1-closeout 1.3): the appliesTo scans test whether a row has a list by its stored length.
// Comparing the value (`<> '[]'`) read every overflow page of a row above the load bound, which the CASE in the SELECT
// then did not even return. Synthetic data only.

const ROOT = resolve("/wi-fixture/scan-reads");
const HAS_LIST = /octet_length\((k\.)?applies_to_json\) <> 2/;
const LOAD_BOUNDED = /CASE WHEN octet_length\((k\.)?applies_to_json\) >/;
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A file database with one ordinary Knowledge and `oversized` hand-edited rows of `characters` characters each. */
function seeded(
  oversized: number,
  characters: number,
): { path: string; store: WorkIntelligenceStore; db: DatabaseSync; projectId: string } {
  const directory = mkdtempSync(join(tmpdir(), "wi-scan-reads-"));
  directories.push(directory);
  const path = join(directory, "work-intelligence.sqlite");
  const store = builtBeforeReads(
    new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } }),
  );
  const db = (store as unknown as { db: DatabaseSync }).db;
  const project = store.addProject("Synthetic scan reads", ROOT);
  store.updateProject(project.id, { status: "tracked" });
  const record = (key: string) => {
    const recorded = store.recordKnowledge({
      projectRoot: ROOT,
      idempotencyKey: key,
      kind: "gotcha",
      title: `Synthetic rule ${key}`,
      body: "Synthetic.",
      appliesTo: ["src/a.ts"],
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    return recorded.knowledge.id;
  };
  record("normal");
  for (let row = 0; row < oversized; row += 1) {
    db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(
      JSON.stringify(["src/a.ts", "x".repeat(characters)]),
      record(`oversized-${row}`),
    );
  }
  return { path, store, db, projectId: project.id };
}

/**
 * The appliesTo scans, as the store runs them: the in-doubt list behind attention, and finalize's look for any Knowledge
 * with a list before its hint. The hint, file history, recall and context (paths given or inferred from the task) find
 * their Knowledge by key and scan nothing.
 */
function scans(store: WorkIntelligenceStore, db: DatabaseSync, projectId: string): Captured[] {
  const calls = capture(db, /applies_to_json/, () => {
    store.finalizeSession({
      projectRoot: ROOT,
      idempotencyKey: "scan-reads",
      title: "Synthetic lease change",
      summary: "Synthetic lease change.",
      changedFiles: ["src/a.ts"],
    });
    store.getFileHistory({ projectRoot: ROOT, paths: ["src/a.ts"] });
    store.recall({ projectRoot: ROOT, paths: ["src/a.ts"], limit: 8 });
    store.getContext(ROOT, { task: "synthetic lease change" });
    store.getAttention({ projectId });
  }).filter((call) => HAS_LIST.test(call.sql));
  const distinct = new Map(calls.map((call) => [call.sql, call]));
  return [...distinct.values()];
}

/** The same statement with the value comparison the scans used before round 5. */
function comparingValue(call: Captured): Captured {
  return {
    ...call,
    sql: call.sql.replace(HAS_LIST, (_, alias: string | undefined) => `${alias ?? ""}applies_to_json <> '[]'`),
  };
}

describe("appliesTo scans test a stored list by its length", () => {
  it("runs two scans whose plans are the ones the value comparison had", () => {
    const { store, db, projectId } = seeded(1, 10);
    try {
      const found = scans(store, db, projectId);
      expect(found).toHaveLength(2);
      for (const call of found) expect(explain(db, call), call.sql).toBe(explain(db, comparingValue(call)));
    } finally {
      store.close();
    }
  });

  it.skipIf(process.platform !== "linux")(
    "reads no page of a row above the load bound: the bytes do not grow with its size (Linux)",
    () => {
      const small = seeded(3, 2_600_000);
      const smallScans = scans(small.store, small.db, small.projectId);
      small.store.close();
      const large = seeded(3, 3_200_000);
      const largeScans = scans(large.store, large.db, large.projectId);
      large.store.close();
      expect(largeScans).toHaveLength(2);
      for (const [index, call] of largeScans.entries()) {
        const bySize = [coldReadBytes(small.path, smallScans[index]!), coldReadBytes(large.path, call)];
        const before = coldReadBytes(large.path, comparingValue(call));
        expect(bySize[1]!.rows, call.sql).toBe(before.rows);
        if (!LOAD_BOUNDED.test(call.sql)) {
          // The in-doubt list returns the stored list itself: the staleness check reads such a row, by design. rchar
          // counts every read of the process, so two runs of the same plan can differ by a few bytes (CI measured 4 of
          // 9.6 MB); one page is the tolerance.
          expect(bySize[1]!.bytes, call.sql).toBeLessThanOrEqual(before.bytes + 4_096);
          continue;
        }
        // Measured: the value comparison read 9.7 MB for three 3.2 MB rows; the length reads a few pages.
        expect(bySize[1]!.bytes, `${call.sql}\n${JSON.stringify(bySize)}`).toBeLessThan(64 * 1024);
        expect(Math.abs(bySize[1]!.bytes - bySize[0]!.bytes), call.sql).toBeLessThan(16 * 1024);
        expect(before.bytes, call.sql).toBeGreaterThan(9 * 1024 * 1024);
      }
    },
  );
});
