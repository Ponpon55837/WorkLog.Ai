import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections, indexSearch } from "../helpers/build-projections.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";

/*
 * Catching up changed Search documents must do work linear in their number. Executions and VM steps count every statement
 * the slices run; FTS5 flushes and merges its segments through statements of its own, which neither counter sees, so the
 * probe's `changes` (rows written, FTS5's shadow-table rows included) is their countable trace. The bytes FTS5 leaves in
 * search_fts_data are not: a merge can shrink them, so they move up and down between runs of one shape. A sync that
 * deleted and inserted interleaved, one document at a time, wrote 11% more rows here and 14% more at 5,000 documents,
 * where it took 2.4 times as long (the work baseline catches that level change exactly; docs/testing.md, "讀取工作量").
 */

const SMALL = 150;
const LARGE = SMALL * 4;
/** Per-document work at LARGE may exceed the SMALL one by this factor; anything superlinear crosses it. */
const PER_DOCUMENT_GROWTH = 1.25;

let base: string;
let store: WorkIntelligenceStore;

function syncWork(count: number) {
  const db = store.databaseHandle;
  db.prepare(
    "UPDATE sessions SET title = title || ' again' WHERE id IN (SELECT id FROM sessions ORDER BY id LIMIT ?)",
  ).run(count);
  const { totals } = withReadProbe(db, () => indexSearch(db));
  return { executions: totals.executions, vmSteps: totals.vmSteps, changes: totals.changes };
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "wi-sync-work-"));
  store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Apiary", base);
  store.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < LARGE; index += 1) {
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
    const result = store.finalizeSession({
      projectRoot: base,
      idempotencyKey: `sync-${index}`,
      title: `Hive session ${index} comb ${index % 37}`,
      summary: `Tended frame ${index} and queen cell ${index % 53} of the apiary, brood ${index % 11}.`,
      completedAt: at,
      workSummary: {
        outcomes: [`Outcome ${index}`],
        scope: [`src/hive-${index % 20}.ts`],
        decisions: [`Decision ${index % 29}`],
        verification: ["pnpm test passed"],
        nextSteps: [`Inspect frame ${index}`],
      },
      changedFiles: [`src/hive-${index % 20}.ts`, `src/frame-${index % 40}/index.ts`],
      verification: { status: "passed", summary: "synthetic" },
      events: [{ type: "execution", summary: `Step ${index} smoked super ${index % 17}`, occurredAt: at }],
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
  }
  buildProjections(store);
}, 120_000);

afterAll(() => {
  store.close();
  rmSync(base, { recursive: true, force: true });
});

describe("Search index sync work", () => {
  it("grows linearly with the dirty documents, FTS5's own segment writes included", () => {
    syncWork(SMALL);
    const small = syncWork(SMALL);
    const large = syncWork(LARGE);
    const ratio = LARGE / SMALL;
    const label = JSON.stringify({ small, large });
    expect(small.changes, `the sync wrote rows: ${label}`).toBeGreaterThan(0);
    expect(large.executions, `statement executions: ${label}`).toBeLessThanOrEqual(small.executions * ratio);
    expect(large.changes, `rows written: ${label}`).toBeLessThanOrEqual(small.changes * ratio * PER_DOCUMENT_GROWTH);
    if (vmStepsAvailable()) {
      expect(large.vmSteps!, `VM steps: ${label}`).toBeLessThanOrEqual(small.vmSteps! * ratio * PER_DOCUMENT_GROWTH);
    }
  });
});
