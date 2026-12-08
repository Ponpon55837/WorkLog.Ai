// #659 mcp-a round 7 (invariants advice V3, V4, V5): an import's refusal bounds must be at least the largest value a
// write can store, and three resource bounds are not: 2,000,000 characters per value (a metadata merge and a summary
// append have no total), 200,000 rows in all, and 100 levels of JSON nesting. A product write can store what the
// product's own export then cannot import. Known, and to close in phase 3 and before 1.8.0 (changed files and summaries
// by the data structure that replaces the lists, the row count by the import plan's memory model, the depth by a bound
// on the write). Target: what a write stores exports and imports again, on both import paths.
// Written only against calls that exist on the base ref (3028c80a); synthetic data only.
import { describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../../helpers/import-paths.js";
import { fixture } from "../../helpers/repro-fixture.js";

const COMPLETED_AT = "2031-03-01T00:00:00.000Z";

function seeded(name: string) {
  const f = fixture();
  const { root, id } = f.project(name);
  const finalized = f.store.finalizeSession({
    projectRoot: root,
    idempotencyKey: name,
    title: "Synthetic session",
    summary: "Synthetic.",
    completedAt: COMPLETED_AT,
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected a Session.");
  return { ...f, root, id, sessionId: finalized.session.id };
}

function importsAgain(path: (typeof IMPORT_PATHS)[number], bundle: Parameters<typeof importThrough>[2]) {
  const destination = new WorkIntelligenceStore(":memory:");
  try {
    importThrough(path, destination, bundle);
  } finally {
    destination.close();
  }
}

describe("#659 V3: a write stores a value past 2,000,000 characters that its own export cannot import", () => {
  it("#659 V3a: changed files merged until the list is 2,191,102 characters export and import again", () => {
    const f = seeded("v3a");
    for (let round = 0; round < 11; round += 1)
      f.store.updateSessionMetadata({
        sessionId: f.sessionId,
        changedFilesMode: "merge",
        changedFiles: Array.from({ length: 200 }, (_, index) => `src/m${round * 1_000 + index}/${"y".repeat(980)}.ts`),
      });
    const bundle = f.store.exportProjectData({ type: "project", projectId: f.id });
    const stored = (bundle.tables.sessions[0] as Record<string, string>).changed_files_json!;
    expect(stored.length).toBeGreaterThan(2_000_000);
    for (const path of IMPORT_PATHS) expect(() => importsAgain(path, bundle), path).not.toThrow();
  }, 120_000);

  it("#659 V3b: a summary appended to until it is 2,020,204 characters exports and imports again", () => {
    const f = seeded("v3b");
    for (let round = 0; round < 101; round += 1)
      f.store.updateSessionSummary({
        sessionId: f.sessionId,
        idempotencyKey: `append-${round}`,
        mode: "append",
        summary: "w".repeat(20_000),
      });
    const bundle = f.store.exportProjectData({ type: "project", projectId: f.id });
    expect((bundle.tables.sessions[0] as Record<string, string>).summary!.length).toBeGreaterThan(2_000_000);
    for (const path of IMPORT_PATHS) expect(() => importsAgain(path, bundle), path).not.toThrow();
  }, 120_000);
});

describe("#659 V4: an export of more than 200,000 rows in all cannot be imported", () => {
  it("#659 V4: an export with 200,000 work events imports again", () => {
    // Scale M (20,000 Sessions of 10 events) is this size; the rows are cloned from one a write made.
    const f = seeded("v4");
    f.store.finalizeSession({
      projectRoot: f.root,
      idempotencyKey: "v4-events",
      title: "Synthetic session with an event",
      summary: "Synthetic.",
      completedAt: "2031-03-02T00:00:00.000Z",
      changedFiles: [],
      verification: { status: "passed" },
      events: [{ type: "note", summary: "Synthetic event." }],
    });
    const bundle = f.store.exportProjectData({ type: "project", projectId: f.id });
    const events = bundle.tables.work_events as unknown as Array<Record<string, string | number | null>>;
    expect(events.length).toBeGreaterThan(0);
    const template = events[0]!;
    (bundle.tables as unknown as Record<string, unknown>).work_events = Array.from({ length: 200_000 }, (_, index) => ({
      ...template,
      id: `synthetic-event-${index}`,
    }));
    for (const path of IMPORT_PATHS) expect(() => importsAgain(path, bundle), path).not.toThrow();
  }, 600_000);
});

describe("#659 V5: an event's details nested past 100 levels cannot be imported", () => {
  it("#659 V5: an event whose details are 120 levels deep exports and imports again", () => {
    const f = seeded("v5");
    let details: Record<string, unknown> = { leaf: 1 };
    for (let level = 1; level < 120; level += 1) details = { n: details };
    const finalized = f.store.finalizeSession({
      projectRoot: f.root,
      idempotencyKey: "v5-events",
      title: "Synthetic session with a deep event",
      summary: "Synthetic.",
      completedAt: "2031-03-02T00:00:00.000Z",
      changedFiles: [],
      verification: { status: "passed" },
      events: [{ type: "note", summary: "Synthetic event.", details }],
    });
    expect(finalized.outcome).toBe("finalized");
    const bundle = f.store.exportProjectData({ type: "project", projectId: f.id });
    for (const path of IMPORT_PATHS) expect(() => importsAgain(path, bundle), path).not.toThrow();
  });
});
