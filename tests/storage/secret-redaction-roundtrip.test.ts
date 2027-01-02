import { Buffer } from "node:buffer";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { readProjectDataImportBytes } from "../../packages/storage/src/project-data-import-stream.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Fictional data only. A Session whose private-key header and footer sit in different sections of its work summary,
// and an event whose details name credential keys, must come out of write, export, import and db:redact with the same
// shape and the same masking.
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
// The work summary is one stored field: from the header to the footer every entry is masked, as 1.7.28 masked it on
// export; every section keeps its entries.
const MASKED_WORK_SUMMARY = {
  outcomes: ["header [REDACTED:private_key]"],
  scope: ["[REDACTED:private_key]"],
  decisions: [],
  verification: ["[REDACTED:private_key]"],
  nextSteps: ["[REDACTED:private_key] too"],
};
const MASKED_DETAILS = {
  password: "[REDACTED:environment_secret]",
  authorization: "Bearer [REDACTED:environment_secret]",
};

function createSource(): { root: string; databasePath: string; store: WorkIntelligenceStore; projectId: string } {
  const root = makeTemporaryDirectory("wi-redaction-roundtrip-");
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
  it("masks credential keys and a key split across sections when written, and keeps every work summary entry", () => {
    const { store } = createSource();
    const db = (store as unknown as { db: DatabaseSync }).db;
    expect(JSON.parse(detailsRow(db))).toEqual(MASKED_DETAILS);
    const summary = db.prepare("SELECT work_summary_json AS v, redaction_count AS n FROM sessions").get() as {
      v: string;
      n: number;
    };
    expect(JSON.parse(summary.v)).toMatchObject(MASKED_WORK_SUMMARY);
    // Two in the details, one marker for each of the four work summary entries the key covers.
    expect(summary.n).toBe(6);
  });

  it("exports what was stored, byte for byte, and imports it without losing a part", () => {
    const { store, projectId } = createSource();
    const db = (store as unknown as { db: DatabaseSync }).db;
    const stored = db.prepare("SELECT work_summary_json AS v, redaction_count AS n FROM sessions").get() as {
      v: string;
      n: number;
    };
    const bundle = store.exportProjectData({ projectIds: [projectId] });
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
    ).toMatchObject(MASKED_WORK_SUMMARY);
    expect(JSON.parse(detailsRow(copy))).toEqual(MASKED_DETAILS);
  });

  it("db:redact masks old plain details in place and leaves the masked work summary as stored", () => {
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
      ).toMatchObject(MASKED_WORK_SUMMARY);
    } finally {
      read.close();
    }
    expect(redactDatabase({ databasePath }).redactions.total).toBe(0);
  });

  it("stores details written by hand or by another tool as JSON.stringify writes them, masked, on both import paths", () => {
    const { store, projectId, root } = createSource();
    const bundle = store.exportProjectData({ projectIds: [projectId] });
    const event = bundle.tables.work_events.find((row) => String(row.details_json ?? "").includes("password"))!;
    // The first "password" is read by no parser: it is dropped with its value, and the one read is masked.
    event.details_json =
      '{ "n": 9007199254740993, "f": 1e400, "a": 1.10, "d":"x", "d":"y",\n  "password":"Shadowed1abcd", "password":"Hunter2abcd", "\\u0041":"keep" }';
    const expected =
      '{"n":9007199254740992,"f":null,"a":1.1,"d":"y","password":"[REDACTED:environment_secret]","A":"keep"}';

    const whole = new WorkIntelligenceStore(":memory:");
    stores.push(whole);
    whole.importProjectData({ bundle });
    expect(detailsRow((whole as unknown as { db: DatabaseSync }).db)).toBe(expected);

    const streamed = new WorkIntelligenceStore(":memory:");
    stores.push(streamed);
    const validated = readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle })), {
      envelope: "request",
      spillPath: join(root, "import.spill"),
    });
    try {
      streamed.importProjectData(validated);
    } finally {
      validated.dispose();
    }
    expect(detailsRow((streamed as unknown as { db: DatabaseSync }).db)).toBe(expected);
  });

  it("keeps the redaction count and the diagram through repeated export and import round trips", () => {
    const { store, projectId, databasePath } = createSource();
    const sessionId = (store as unknown as { db: DatabaseSync }).db.prepare("SELECT id FROM sessions").get() as {
      id: string;
    };
    const attached = store.attachDiagram({
      sessionId: sessionId.id,
      idempotencyKey: "diagram",
      title: "Flow",
      kind: "architecture",
      formatVersion: 1,
      source: JSON.stringify({ version: 1, nodes: [{ id: "entry", label: "Entry" }] }),
    });
    if (attached.outcome !== "diagram_attached") throw new Error("Expected a diagram.");
    store.close();
    stores.splice(0);
    // A label written before masking: 200 characters, at its limit, holding a value shorter than its marker.
    const seed = new DatabaseSync(databasePath);
    seed.prepare("UPDATE session_diagrams SET source = ?").run(
      JSON.stringify({
        version: 1,
        nodes: [{ id: "entry", label: `${"x".repeat(179)} password=Hunter2abcd` }],
        edges: [],
        groups: [],
        paths: [],
      }),
    );
    seed.close();
    const source = new WorkIntelligenceStore(databasePath);
    stores.push(source);

    let bundle = source.exportProjectData({ projectIds: [projectId] });
    const seen: Array<{ count: number; diagram: string }> = [];
    for (let trip = 0; trip < 3; trip += 1) {
      const copy = new WorkIntelligenceStore(":memory:");
      stores.push(copy);
      copy.importProjectData({ bundle });
      const db = (copy as unknown as { db: DatabaseSync }).db;
      seen.push({
        count: (db.prepare("SELECT redaction_count AS n FROM sessions").get() as { n: number }).n,
        diagram: (db.prepare("SELECT source AS v FROM session_diagrams").get() as { v: string }).v,
      });
      bundle = copy.exportProjectData({ projectIds: [projectId] });
    }
    expect(seen[0]!.diagram).not.toContain("Hunter2abcd");
    // Masking makes the label longer than 200 characters, so its tail becomes one marker.
    expect(seen[0]!.diagram).toContain(`"label":"${"x".repeat(171)}[REDACTED:environment_secret]"`);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  });
  it("keeps all five summary sections and three appliesTo entries through both imports and db:redact", () => {
    const { store, projectId, root, databasePath } = createSource();
    const appliesTo = ["a -----BEGIN PRIVATE KEY----- x", "src/**", "y -----END PRIVATE KEY----- z"];
    store.recordKnowledge(
      {
        projectRoot: join(root, "project"),
        idempotencyKey: "three",
        kind: "gotcha",
        title: "Three",
        body: "body",
        appliesTo,
      },
      "user",
    );
    const shapes = (target: DatabaseSync) => {
      const column = (sql: string) => JSON.parse((target.prepare(sql).get() as { v: string }).v) as object;
      return {
        sections: Object.keys(column("SELECT work_summary_json AS v FROM sessions")).sort(),
        entries: (column("SELECT applies_to_json AS v FROM knowledge") as string[]).length,
      };
    };
    const kept = { sections: ["decisions", "nextSteps", "outcomes", "scope", "verification"], entries: 3 };
    const bundle = store.exportProjectData({ projectIds: [projectId] });

    const whole = new WorkIntelligenceStore(":memory:");
    stores.push(whole);
    whole.importProjectData({ bundle });
    expect(shapes((whole as unknown as { db: DatabaseSync }).db)).toEqual(kept);

    const streamed = new WorkIntelligenceStore(":memory:");
    stores.push(streamed);
    const validated = readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle })), {
      envelope: "request",
      spillPath: join(root, "import.spill"),
    });
    try {
      streamed.importProjectData(validated);
    } finally {
      validated.dispose();
    }
    expect(shapes((streamed as unknown as { db: DatabaseSync }).db)).toEqual(kept);

    store.close();
    stores.splice(stores.indexOf(store), 1);
    const seed = new DatabaseSync(databasePath);
    seed.prepare("UPDATE knowledge SET applies_to_json = ?").run(JSON.stringify(appliesTo));
    seed.close();
    redactDatabase({ databasePath, apply: true, backup: { directory: join(root, "backups") } });
    const read = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(shapes(read)).toEqual(kept);
      expect((read.prepare("SELECT applies_to_json AS v FROM knowledge").get() as { v: string }).v).not.toContain(
        "BEGIN",
      );
    } finally {
      read.close();
    }
  });
});
