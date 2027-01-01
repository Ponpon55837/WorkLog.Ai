// #659 V3, V4, V5 (#735): what a write stores, the product's own export holds and both import paths take back. A write
// that would store a value past 2,000,000 characters or 100 levels of JSON is refused and stores nothing, and an export
// of more than 200,000 rows in all is refused. Written only against calls that exist on the base ref (3028c80a);
// synthetic data only.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../../helpers/import-paths.js";
import { copyRows, fixture } from "../../helpers/repro-fixture.js";
import { everyProject } from "../../helpers/every-project.js";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.js";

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

const rowsOf = (f: ReturnType<typeof seeded>) =>
  ["sessions", "work_events", "session_summary_updates"].map((table) =>
    f.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
  );

/** The exported Session, once both import paths have taken the export back. */
function sessionImportedAgain(f: ReturnType<typeof seeded>): Record<string, string> {
  const bundle = f.store.exportProjectData({ projectIds: [f.id] });
  for (const path of IMPORT_PATHS) expect(() => importsAgain(path, bundle), path).not.toThrow();
  return bundle.tables.sessions[0] as unknown as Record<string, string>;
}

function importsAgain(path: (typeof IMPORT_PATHS)[number], bundle: Parameters<typeof importThrough>[2]) {
  const destination = new WorkIntelligenceStore(":memory:");
  try {
    importThrough(path, destination, bundle);
  } finally {
    destination.close();
  }
}

describe("#659 V3: a write that would store a value past 2,000,000 characters is refused", () => {
  it("#659 V3a: a merge that would take changed files past the limit stores nothing, and a replacement is stored", () => {
    const f = seeded("v3a");
    const merge = (round: number) =>
      f.store.updateSessionMetadata({
        sessionId: f.sessionId,
        changedFilesMode: "merge",
        changedFiles: Array.from({ length: 200 }, (_, index) => `src/m${round * 1_000 + index}/${"y".repeat(980)}.ts`),
      });
    // The provenance the merges build reaches the limit first.
    let before = rowsOf(f);
    expect(() => {
      for (let round = 0; round < 11; round += 1) {
        before = rowsOf(f);
        merge(round);
      }
    }).toThrow(/2,000,000/);
    expect(rowsOf(f)).toEqual(before);
    f.store.updateSessionMetadata({ sessionId: f.sessionId, changedFilesMode: "replace", changedFiles: ["src/b.ts"] });
    expect(sessionImportedAgain(f).changed_files_json).toBe('["src/b.ts"]');
  }, 120_000);

  it("#659 V3b: an append that would take the summary past the limit stores nothing, and a replacement is stored", () => {
    const f = seeded("v3b");
    const update = (key: string, mode: "append" | "replace", summary: string) =>
      f.store.updateSessionSummary({ sessionId: f.sessionId, idempotencyKey: key, mode, summary });
    for (let round = 0; round < 99; round += 1) update(`append-${round}`, "append", "w".repeat(20_000));
    const before = rowsOf(f);
    expect(() => update("over", "append", "w".repeat(20_000))).toThrow(/2,000,000/);
    expect(rowsOf(f)).toEqual(before);
    update("replaced", "replace", "Short.");
    expect(sessionImportedAgain(f).summary).toBe("Short.");
  }, 120_000);
});

describe("#659 V4: 200,000 rows in all import again, and an export of more is refused", () => {
  it("#659 V4: exactly 200,000 rows import on both paths, and 200,001 are not exported", () => {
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
    const template = f.db.prepare("SELECT * FROM work_events LIMIT 1").get() as Record<string, unknown>;
    const add = copyRows(f.db, "work_events", template);
    const total = () =>
      Object.values(f.store.exportProjectData(everyProject(f.store)).tables).reduce(
        (sum, rows) => sum + rows.length,
        0,
      );
    const missing = 200_000 - total();
    f.db.exec("BEGIN");
    for (let index = 0; index < missing; index += 1) add({ id: `synthetic-event-${index}` });
    f.db.exec("COMMIT");
    expect(total()).toBe(200_000);
    sessionImportedAgain(f);
    add({ id: "synthetic-event-over" });
    const directory = makeTemporaryDirectory("work-intelligence-v4-");
    try {
      expect(() => f.store.writeProjectDataExport(everyProject(f.store), join(directory, "export.json"))).toThrow(
        /records/,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 600_000);
});

describe("#659 V5: an event's details nested past 100 levels are refused", () => {
  it("#659 V5: details of 120 levels store nothing, and a flattened resend with the same key is stored", () => {
    const f = seeded("v5");
    const finalize = (details: Record<string, unknown>) =>
      f.store.finalizeSession({
        projectRoot: f.root,
        idempotencyKey: "v5-events",
        title: "Synthetic session with a deep event",
        summary: "Synthetic.",
        completedAt: "2031-03-02T00:00:00.000Z",
        changedFiles: [],
        verification: { status: "passed" },
        events: [{ type: "note", summary: "Synthetic event.", details }],
      });
    let details: Record<string, unknown> = { leaf: 1 };
    for (let level = 1; level < 120; level += 1) details = { n: details };
    const before = rowsOf(f);
    expect(() => finalize(details)).toThrow(/100/);
    expect(rowsOf(f)).toEqual(before);
    expect(finalize({ leaf: 1 }).outcome).toBe("finalized");
    sessionImportedAgain(f);
  });
});
