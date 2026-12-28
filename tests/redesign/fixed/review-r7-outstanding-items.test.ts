// Reproduction of the r7 red-team point on MF5's continuation (review-r7.md, item 3, second part; c4-gate B16): a
// file-history page read every pending outstanding item of each listed Session to show at most two, so a Session with
// 1,000 pending items (as a formal import can bring) read 1,000 item rows for a page of one Session.
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { withReadProbe } from "../../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import { fixture } from "../../helpers/repro-fixture.js";
import { buildProjectionsIfAny } from "../../helpers/projections-if-any.js";
import { everyProject } from "../../helpers/every-project.js";

const targets: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of targets.splice(0)) store.close();
});

/** Three Sessions on one path, the middle one with 1,000 pending items, imported into a new database. */
function importedBacklog() {
  const f = fixture();
  buildProjectionsIfAny(f.store);
  const owner = f.project("backlog");
  f.finalize(owner, "newest", { completedAt: "2026-01-03T00:00:00.000Z", files: ["src/beam.ts"] });
  const heavy = f.finalize(owner, "heavy", {
    completedAt: "2026-01-02T00:00:00.000Z",
    files: ["src/beam.ts"],
    nextSteps: ["Seed item"],
  });
  f.finalize(owner, "oldest", { completedAt: "2026-01-01T00:00:00.000Z", files: ["src/beam.ts"] });
  const bundle = f.store.exportProjectData(everyProject(f.store));
  const seed = bundle.tables.outstanding_items.find((row) => row.source_session_id === heavy)!;
  bundle.tables.outstanding_items = Array.from({ length: 1_000 }, (_, index) => ({
    ...seed,
    id: `r7-item-${String(index).padStart(4, "0")}`,
    position: index,
    text: `Backlog item ${index}`,
  }));
  bundle.tables.outstanding_item_events = [];
  // The list holds the items the rows stand for.
  bundle.tables.sessions = bundle.tables.sessions.map((session) =>
    session.id === heavy
      ? {
          ...session,
          work_summary_json: JSON.stringify({
            ...(JSON.parse(String(session.work_summary_json)) as object),
            nextSteps: bundle.tables.outstanding_items.map((row) => row.text),
          }),
        }
      : session,
  );
  const target = new WorkIntelligenceStore(":memory:");
  buildProjectionsIfAny(target);
  targets.push(target);
  target.importProjectData({ bundle });
  for (const project of target.listProjects()) target.updateProject(project.id, { status: "tracked" });
  return { store: target, db: (target as unknown as { db: DatabaseSync }).db, root: owner.root, heavy };
}

describe("review r7 B16: a listed Session's outstanding items are read as shown plus one count", () => {
  it("review r7 B16: a file-history continuation at limit 1 over a Session with 1,000 pending items reads at most two item rows", () => {
    const { store, db, root, heavy } = importedBacklog();
    const first = store.getFileHistory({ projectRoot: root, paths: ["src/beam.ts"], limit: 1 });
    if (first.outcome !== "file_history") throw new Error("Expected file history.");
    expect(first.files[0]!.totals.pendingItems).toBe(1_000);
    const cursor = (first.files[0]!.recent.completeness as { nextCursor?: string }).nextCursor!;
    const probed = withReadProbe(db, () =>
      store.getFileHistory({ projectRoot: root, paths: ["src/beam.ts"], limit: 1, cursor }),
    );
    const page = probed.value;
    if (page.outcome !== "file_history_page") throw new Error("Expected a file history page.");
    expect(page.items.map((item) => item.id)).toEqual([heavy]);
    const shown = page.items[0]!.pendingItems ?? [];
    expect(shown.map((item) => item.text)).toEqual(["Backlog item 0", "Backlog item 1"]);
    expect(page.items[0]!.pendingItemsOmitted).toBe(998);
    const itemReads = [...probed.totals.bySql].filter(([sql]) => /\boutstanding_items\b/.test(sql));
    const itemRows = itemReads.filter(([sql]) => /\btext\b/.test(sql)).reduce((sum, [, read]) => sum + read.rows, 0);
    const counts = itemReads.filter(([sql]) => /COUNT\(\*\)/.test(sql)).map(([, read]) => read);
    const countRows = counts.reduce((sum, read) => sum + read.rows, 0);
    expect(itemRows, "item rows returned: at most the largest number a text level shows").toBeLessThanOrEqual(2);
    expect(countRows, "one count row per listed Session").toBe(1);
    // The count itself reads the Session's pending entries of the covering index, as stated in the notes (C2).
    expect(counts.reduce((sum, read) => sum + read.aggregatedRows, 0)).toBe(1_000);
    expect(itemReads.flatMap(([, read]) => read.unboundedSteps)).toEqual([]);
    const [countSql] = itemReads.find(([sql]) => /COUNT\(\*\)/.test(sql))!;
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${countSql}`).all() as Array<{ detail: string }>).map(
      (row) => row.detail,
    );
    expect(plan.join("\n"), "the count is answered from an index alone").toMatch(
      /USING COVERING INDEX idx_outstanding_items_project_status/,
    );
  });
});
