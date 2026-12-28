// What the design for two computers' rows under one idempotency key (#659) rests on, asked of the product as it is.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProjectDataExport, ProjectDataTable } from "../../packages/core/src/index.js";
import {
  arriving,
  bringIn,
  deleteForGood,
  exportOf,
  finalizedId,
  finalizeUnderKey,
  firstComputer,
  KEY,
  nextComputer,
  record,
  summaries,
  type Computer,
} from "../helpers/two-computers.js";

const HANDOFF = ".openspec/handoffs/one.md";

function importHandoff(on: Computer, text: string): string {
  mkdirSync(join(on.root, ".openspec/handoffs"), { recursive: true });
  writeFileSync(
    join(on.root, HANDOFF),
    `# Fictional handoff\n\nStatus: completed\nDate: 2026-01-01\n\n## Summary\n\n${text}\n`,
  );
  const applied = on.f.store.importHandoffs({ projectRoot: on.root, sourcePaths: [HANDOFF] });
  if (applied.outcome !== "imported" || !applied.imported[0]) throw new Error(JSON.stringify(applied));
  return applied.imported[0].id;
}

/** The file as it would be had both computers given the record one id. */
const underOneId = (bundle: ProjectDataExport, from: string, to: string): ProjectDataExport =>
  JSON.parse(JSON.stringify(bundle).replaceAll(from, to)) as ProjectDataExport;

const count = (on: Computer, table: ProjectDataTable, sessionId: string, condition = "1") =>
  Number(on.f.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ? AND ${condition}`).get(sessionId)!.n);

describe("a finalize and the open record under its key", () => {
  it("rewrites an imported start record with another work's start, not only with its completion", () => {
    const a = firstComputer();
    const b = nextComputer(a);
    const started = finalizedId(finalizeUnderKey(a, "one", "in_progress"));
    bringIn(b, exportOf(a));

    expect(finalizedId(finalizeUnderKey(b, "two", "in_progress"))).toBe(started);
    expect(summaries(b)).toEqual({ [started]: "Summary two." });
  });

  it("gives an imported start record a print of this computer once an update of it is stored here", () => {
    const a = firstComputer();
    const b = nextComputer(a);
    const started = finalizedId(finalizeUnderKey(a, "one", "in_progress"));
    bringIn(b, exportOf(a));
    const isPrinted = () =>
      b.f.db.prepare("SELECT request_fingerprint IS NOT NULL AS yes FROM sessions WHERE id = ?").get(started)!.yes;

    expect(isPrinted()).toBe(0);
    finalizeUnderKey(b, "one, further", "in_progress");
    expect(isPrinted()).toBe(1);
  });
});

describe("a key that is another record's id", () => {
  it("keeps that record out when its file arrives with its id for a key", () => {
    const a = firstComputer();
    const b = nextComputer(a);
    const idA = record(a, "one");
    b.f.finalize(b, idA, { completedAt: "2026-01-02T00:00:00.000Z", files: ["src/b.ts"] });

    const preview = bringIn(b, arriving(b.f.db, exportOf(a), "own id"));
    expect(summaries(b)).not.toHaveProperty(idA);
    expect(preview.conflictDetails).toContainEqual(
      expect.objectContaining({ table: "sessions", id: idA, category: "unique" }),
    );
  });
});

describe("whether a database ever took a record from a file", () => {
  it("is what the audits of its imports say", () => {
    const added = (on: Computer) =>
      Number(
        on.f.db
          .prepare(
            "SELECT COALESCE(SUM(json_extract(additions_json, '$.sessions')), 0) AS n FROM project_data_import_audits",
          )
          .get()!.n,
      );
    const a = firstComputer();
    const b = nextComputer(a);
    expect([added(a), added(b)]).toEqual([0, 1]);
    bringIn(a, exportOf(b));
    expect(added(a)).toBe(0);
  });
});

describe("one handoff file imported on two computers, had both given the record one id", () => {
  it("leaves one record with the later import's text and the events and the snapshots of both", () => {
    const a = firstComputer();
    const b = nextComputer(a);
    const idA = importHandoff(a, "The newer text of the file.");
    const idB = importHandoff(b, "The older text, not yet pulled.");
    a.f.db
      .prepare(
        "UPDATE sessions SET updated_at = '2026-01-03T00:00:00.000Z', content_updated_at = '2026-01-03T00:00:00.000Z' WHERE id = ?",
      )
      .run(idA);
    b.f.db
      .prepare(
        "UPDATE sessions SET updated_at = '2026-01-04T00:00:00.000Z', content_updated_at = '2026-01-04T00:00:00.000Z' WHERE id = ?",
      )
      .run(idB);

    bringIn(a, underOneId(exportOf(b), idB, idA));
    expect(summaries(a)[idA]).toContain("The older text, not yet pulled.");
    expect(count(a, "raw_snapshots", idA)).toBe(2);
    expect(count(a, "work_events", idA, "type = 'closing'")).toBe(2);
  });

  it("is offered again after the record was deleted for good", () => {
    const a = firstComputer();
    deleteForGood(a, importHandoff(a, "Done."));
    const preview = a.f.store.previewHandoffImport({ projectRoot: a.root });
    expect("items" in preview && preview.items.map(({ decision }) => decision)).toEqual(["eligible"]);
  });
});

describe("the diagrams of one record completed on two computers", () => {
  it("stay beside a kept text that was completed without them", () => {
    const a = firstComputer();
    const b = nextComputer(a);
    const started = finalizedId(finalizeUnderKey(a, "one", "in_progress"));
    bringIn(b, exportOf(a));
    finalizeUnderKey(a, "one on A");
    b.f.store.finalizeSession({
      projectRoot: b.root,
      idempotencyKey: KEY,
      title: "Title one on B",
      summary: "Summary one on B.",
      verification: { status: "passed" },
      diagrams: [],
    });
    const titles = (on: Computer) =>
      on.f.db
        .prepare("SELECT title FROM session_diagrams WHERE session_id = ?")
        .all(started)
        .map(({ title }) => title);
    expect(titles(b)).toEqual([]);

    bringIn(a, exportOf(b));
    expect(summaries(a)).toEqual({ [started]: "Summary one on B." });
    expect(titles(a)).toEqual(["Diagram one on A"]);
  });
});

describe("the tables the rule for six tables leaves out", () => {
  it("agent_review_requests: the arriving request is left out today", () => {
    const a = firstComputer();
    const b = nextComputer(a);
    const requested = (on: Computer, text: string) => {
      record(on, text);
      const made = on.f.store.createAgentReviewRequest({ projectId: on.id, idempotencyKey: KEY });
      if (made.outcome !== "agent_review_request") throw new Error(JSON.stringify(made));
      on.f.store.cancelAgentReviewRequest(made.request.id);
      return made.request.id;
    };
    requested(a, "one");
    const idB = requested(b, "two");
    expect(bringIn(a, exportOf(b)).conflictDetails).toContainEqual(
      expect.objectContaining({ table: "agent_review_requests", id: idB, category: "unique" }),
    );
  });

  it("metadata_backfill_requests: a new request under an imported one's key is answered with that finished one", () => {
    const a = firstComputer();
    const bare = (on: Computer, key: string) =>
      on.f.store.finalizeSession({ projectRoot: on.root, idempotencyKey: key, title: key, summary: `Bare ${key}.` });
    const b = nextComputer(a);
    bare(a, "bare-a");
    const made = a.f.store.createMetadataBackfillRequest({ projectId: a.id, idempotencyKey: KEY });
    if (made.outcome !== "metadata_backfill_request") throw new Error(made.outcome);
    a.f.store.cancelMetadataBackfillRequest(made.request.id);
    bringIn(b, exportOf(a));
    bare(b, "bare-b");

    expect(b.f.store.createMetadataBackfillRequest({ projectId: b.id, idempotencyKey: KEY })).toMatchObject({
      outcome: "metadata_backfill_request",
      duplicate: true,
      request: { id: made.request.id, status: "cancelled" },
    });
  });
});
