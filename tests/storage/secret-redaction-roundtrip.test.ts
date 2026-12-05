import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

// Fictional data only. A Session whose private-key header and footer sit in different list entries, and an event
// whose details name credential keys, must come out of write, export, import and db:redact with the same shape.
const roots: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK_SUMMARY = {
  outcomes: ["header -----BEGIN PRIVATE KEY----- first"],
  scope: ["src"],
  decisions: [],
  verification: ["checked"],
  nextSteps: ["footer -----END PRIVATE KEY----- too"],
};
const MASKED_DETAILS = {
  password: "[REDACTED:environment_secret]",
  authorization: "Bearer [REDACTED:environment_secret]",
};

function createSource(): { root: string; databasePath: string; store: WorkIntelligenceStore; projectId: string } {
  const root = mkdtempSync(join(tmpdir(), "wi-redaction-roundtrip-"));
  roots.push(root);
  const projectRoot = join(root, "project");
  mkdirSync(projectRoot);
  const databasePath = join(root, "source.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const project = store.addProject("Roundtrip", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: "roundtrip",
    title: "Synthetic",
    summary: "Synthetic.",
    completedAt: "2026-03-01T00:00:00.000Z",
    workSummary: WORK_SUMMARY,
    events: [
      {
        type: "note",
        summary: "config dump",
        details: { password: "Hunter2abcd", authorization: "Bearer abcdefgh1234" },
      },
    ],
  });
  if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  return { root, databasePath, store, projectId: project.id };
}

function detailsRow(db: DatabaseSync): string {
  return (
    db.prepare("SELECT details_json AS v FROM work_events WHERE details_json LIKE '%password%'").get() as { v: string }
  ).v;
}

describe("redaction across write, export, import and db:redact", () => {
  it("masks credential keys when the details are written, and keeps every work summary part", () => {
    const { store } = createSource();
    const db = (store as unknown as { db: DatabaseSync }).db;
    expect(JSON.parse(detailsRow(db))).toEqual(MASKED_DETAILS);
    const summary = db.prepare("SELECT work_summary_json AS v, redaction_count AS n FROM sessions").get() as {
      v: string;
      n: number;
    };
    expect(JSON.parse(summary.v)).toMatchObject(WORK_SUMMARY);
    expect(summary.n).toBe(2);
  });

  it("exports what was stored, byte for byte, and imports it without losing a part", () => {
    const { store, projectId } = createSource();
    const db = (store as unknown as { db: DatabaseSync }).db;
    const stored = db.prepare("SELECT work_summary_json AS v, redaction_count AS n FROM sessions").get() as {
      v: string;
      n: number;
    };
    const bundle = store.exportProjectData({ type: "project", projectId });
    expect(bundle.tables.sessions[0]?.work_summary_json).toBe(stored.v);
    expect(bundle.tables.sessions[0]?.redaction_count).toBe(stored.n);
    const exportedDetails = bundle.tables.work_events
      .map((row) => String(row.details_json ?? ""))
      .find((text) => text.includes("password"));
    expect(JSON.parse(exportedDetails!)).toEqual(MASKED_DETAILS);

    const destination = new WorkIntelligenceStore(":memory:");
    stores.push(destination);
    destination.importProjectData({ bundle });
    const copy = (destination as unknown as { db: DatabaseSync }).db;
    expect(
      JSON.parse((copy.prepare("SELECT work_summary_json AS v FROM sessions").get() as { v: string }).v),
    ).toMatchObject(WORK_SUMMARY);
    expect(JSON.parse(detailsRow(copy))).toEqual(MASKED_DETAILS);
  });

  it("db:redact masks old plain details in place and leaves the work summary whole", () => {
    const { databasePath, store, root } = createSource();
    store.close();
    stores.splice(0);
    const seed = new DatabaseSync(databasePath);
    seed
      .prepare("UPDATE work_events SET details_json = ? WHERE details_json LIKE '%password%'")
      .run(JSON.stringify({ password: "Hunter2abcd", authorization: "Bearer abcdefgh1234" }));
    seed.close();
    expect(redactDatabase({ databasePath }).redactions.total).toBe(2);
    redactDatabase({ databasePath, apply: true, backup: { directory: join(root, "backups") } });
    const read = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(JSON.parse(detailsRow(read))).toEqual(MASKED_DETAILS);
      expect(
        JSON.parse((read.prepare("SELECT work_summary_json AS v FROM sessions").get() as { v: string }).v),
      ).toMatchObject(WORK_SUMMARY);
    } finally {
      read.close();
    }
    expect(redactDatabase({ databasePath }).redactions.total).toBe(0);
  });
});
