import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ATTENTION_KINDS } from "../../packages/core/src/index.js";
import { AgentReviewService } from "../../packages/storage/src/agent-review-service.js";
import { legacyRevisions } from "../../packages/storage/src/attention-legacy-revisions.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { openSnapshotFingerprints } from "../../packages/storage/src/outstanding-cleanup-service.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { buildProjections } from "../helpers/build-projections.js";
import { expectProjectionsMatchFacts } from "../helpers/projection-truth.js";
import { copySample } from "../helpers/sample-copy.js";

vi.mock("../../packages/storage/src/outstanding-cleanup-service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../packages/storage/src/outstanding-cleanup-service.js")>();
  return { ...actual, openSnapshotFingerprints: vi.fn(actual.openSnapshotFingerprints) };
});

vi.mock("../../packages/storage/src/attention-legacy-revisions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../packages/storage/src/attention-legacy-revisions.js")>();
  return { ...actual, legacyRevisions: vi.fn(actual.legacyRevisions) };
});

/*
 * A migration that calls the product's readers runs them on the schema of its own version (#659). Every old sample is
 * given a row of each kind and state those readers look at, so that a reader that asks for something a later migration
 * adds stops an upgrade here.
 */

const SAMPLES = resolve(import.meta.dirname, "../fixtures/upgrade");
const samples = (
  JSON.parse(readFileSync(join(SAMPLES, "manifest.json"), "utf8")) as {
    fixtures: Array<{ file: string; schemaVersion: number }>;
  }
).fixtures;
const AT = "2026-03-01T00:00:00.000Z";

const stores: WorkIntelligenceStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  vi.restoreAllMocks();
});

type Row = Record<string, SQLInputValue>;

const tableSql = (db: DatabaseSync, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)?.sql ?? "") as string;

function insert(db: DatabaseSync, table: string, row: Row): void {
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...names.map((name) => row[name]!),
  );
}

/** Hidden and snoozed reminders, open requests, a superseded record, odd states and unreadable documents. */
function fill(db: DatabaseSync): { superseded: string; reviews: boolean } {
  const reviews = tableSql(db, "agent_review_requests") !== "";
  const projects = db.prepare("SELECT id FROM projects ORDER BY name").all() as Array<{ id: string }>;
  let superseded = "";
  for (const [p, { id: project }] of projects.entries()) {
    const sessions = db
      .prepare("SELECT id FROM sessions WHERE project_id = ? ORDER BY completed_at")
      .all(project) as Array<{ id: string }>;
    const [cited, odd, gone] = sessions.map((session) => session.id) as [string, string, string];
    db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run('{"status":"in_progress"}', cited);
    db.prepare(
      "UPDATE sessions SET changed_files_json = '[', work_summary_json = '{', verification_json = '{}' WHERE id = ?",
    ).run(odd);
    db.prepare("UPDATE sessions SET voided_at = ?, void_reason = 'x' WHERE id = ?").run(AT, gone);
    insert(db, "void_audit", {
      id: `void-${p}`,
      target_type: "session",
      target_id: gone,
      session_id: gone,
      project_id: project,
      action: "voided",
      reason: "x",
      occurred_at: AT,
    });

    const records = db.prepare("SELECT id FROM knowledge WHERE project_id = ? ORDER BY id").all(project) as Array<{
      id: string;
    }>;
    if (records.length > 1) {
      superseded = records[0]!.id;
      db.prepare("UPDATE knowledge SET supersedes_id = ? WHERE id = ?").run(superseded, records[1]!.id);
      db.prepare("UPDATE knowledge SET tags_json = '[', references_json = '{}' WHERE id = ?").run(records[1]!.id);
    }
    insert(db, "knowledge", {
      id: `reviewed-${p}`,
      project_id: project,
      session_id: cited,
      idempotency_key: `reviewed-${p}`,
      kind: "pattern",
      title: "Synthetic reviewed record",
      body: "Synthetic.",
      review_json: '{"reviewedAt":"2026-03-01T00:00:00.000Z"}',
      last_confirmed_at: AT,
      created_at: AT,
      updated_at: AT,
    });
    // A reviewed page with an update asked for, one whose sections lack fields and one whose sections cannot be read.
    db.prepare(
      "UPDATE knowledge_pages SET update_requested_at = ?, checked_through_session_id = ? WHERE project_id = ?",
    ).run(AT, cited, project);
    if (tableSql(db, "knowledge_pages").includes("reviewed_through_revision")) {
      db.prepare("UPDATE knowledge_pages SET reviewed_through_revision = 1 WHERE project_id = ?").run(project);
    }
    for (const [slug, sections] of [
      ["missing-fields", '[{"heading":"x"}]'],
      ["unreadable", "["],
    ]) {
      insert(db, "knowledge_pages", {
        id: `page-${slug}-${p}`,
        project_id: project,
        slug: slug!,
        title: "Synthetic page",
        question: "Synthetic?",
        sections_json: sections!,
        version: 1,
        checked_through_session_id: cited,
        created_at: AT,
        updated_at: AT,
      });
    }

    for (const [scope, status] of [
      ["failed", "failed"],
      ["open", "pending"],
    ]) {
      insert(db, "metadata_backfill_requests", {
        id: `backfill-${scope}-${p}`,
        idempotency_key: `backfill-${scope}-${p}`,
        scope_type: "project",
        project_id: project,
        status: status!,
        requested_at: AT,
      });
      insert(db, "report_synthesis_requests", {
        id: `synthesis-${scope}-${p}`,
        idempotency_key: `synthesis-${scope}-${p}`,
        scope_type: "project",
        project_id: project,
        period: "day",
        range_from: AT,
        range_to: AT,
        status: status!,
        requested_at: AT,
      });
    }
    for (const current of [0, 1]) {
      insert(db, "report_summaries", {
        id: `summary-${current}-${p}`,
        request_id: `synthesis-open-${p}`,
        period: "day",
        range_from: AT,
        range_to: AT,
        project_id: project,
        title: "Synthetic",
        executive_summary: "Synthetic.",
        generated_by_agent: "synthetic",
        prompt_version: "1",
        created_at: `2026-03-0${current + 1}T00:00:00.000Z`,
        is_current: current,
      });
    }

    const first = (table: string) =>
      (db.prepare(`SELECT id FROM ${table} WHERE project_id = ? LIMIT 1`).get(project)?.id ?? "none") as string;
    const sources: Record<string, string> = {
      synthesis: `synthesis-failed-${p}`,
      backfill: `backfill-failed-${p}`,
      decision: first("session_decisions"),
      knowledge: `reviewed-${p}`,
      knowledge_page: first("knowledge_pages"),
      outstanding: first("outstanding_items"),
      metadata: odd,
    };
    for (const kind of ATTENTION_KINDS) {
      for (const [state, until] of [
        ["hidden", null],
        ["snoozed", "2030-01-01T00:00:00.000Z"],
      ] as const) {
        insert(db, "attention_preferences", {
          id: `${state}-${kind}-${p}`,
          project_id: project,
          kind,
          source_id: state === "hidden" ? sources[kind]! : `other-${sources[kind]}`,
          source_revision: "stored-before",
          state,
          snoozed_until: until,
          revision: 1,
          updated_at: AT,
        });
      }
    }

    const item = db
      .prepare("SELECT id, source_session_id, text FROM outstanding_items WHERE project_id = ? LIMIT 1")
      .get(project) as { id: string; source_session_id: string; text: string } | undefined;
    insert(db, "outstanding_cleanup_requests", {
      id: `cleanup-${p}`,
      project_id: project,
      idempotency_key: `cleanup-${p}`,
      status: "pending",
      requested_at: AT,
      item_count: item ? 1 : 0,
    });
    if (item) {
      insert(db, "outstanding_cleanup_request_items", {
        id: `cleanup-item-${p}`,
        request_id: `cleanup-${p}`,
        project_id: project,
        item_id: item.id,
        source_session_id: item.source_session_id,
        position: 0,
        text: item.text,
        item_updated_at: AT,
        source_updated_at: AT,
        source_fingerprint: "stored-before",
        source_completed_at: AT,
      });
    }

    if (!reviews) continue;
    insert(db, "agent_review_requests", {
      id: `review-${p}`,
      project_id: project,
      idempotency_key: `review-${p}`,
      status: "pending",
      requested_at: AT,
      item_count: 2,
    });
    const withKnowledge = tableSql(db, "agent_review_request_items").includes("'knowledge'");
    const items = [
      ["decision", first("session_decisions")],
      ...(withKnowledge ? [["knowledge", `reviewed-${p}`]] : [["candidate", first("knowledge_candidates")]]),
    ];
    for (const [position, [kind, id]] of items.entries()) {
      insert(db, "agent_review_request_items", {
        id: `review-item-${position}-${p}`,
        request_id: `review-${p}`,
        project_id: project,
        item_kind: kind!,
        item_id: id!,
        source_session_id: cited,
        position,
        fingerprint: "stored-before",
      });
    }
  }
  return { superseded, reviews };
}

describe("upgrading a database that holds every state", () => {
  it.each(samples)("from schema $schemaVersion", ({ file, schemaVersion }) => {
    const { databasePath, directory, roots } = copySample(join(SAMPLES, file));
    const raw = new DatabaseSync(databasePath);
    // The seeded values are the point, not their consistency with every trigger of the old schema.
    const { superseded, reviews } = fill(raw);
    raw.close();

    vi.mocked(legacyRevisions).mockClear();
    const reviewed = vi.spyOn(AgentReviewService.prototype, "openItemFingerprints");
    vi.mocked(openSnapshotFingerprints).mockClear();
    const store = new WorkIntelligenceStore(databasePath, { backup: { directory: join(directory, "backups") } });
    stores.push(store);
    const db = store.databaseHandle;

    expect(schemaVersion).toBeLessThan(LATEST_SCHEMA_VERSION);
    expect(db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()!.v).toBe(LATEST_SCHEMA_VERSION);
    expect(new Set(vi.mocked(legacyRevisions).mock.calls.map(([, , kind]) => kind))).toEqual(new Set(ATTENTION_KINDS));
    expect(openSnapshotFingerprints).toHaveBeenCalled();
    expect(reviewed.mock.calls.length > 0).toBe(reviews);
    expect(superseded).not.toBe("");
    expect(db.prepare("SELECT status FROM knowledge WHERE id = ?").get(superseded)!.status).toBe("archived");

    buildProjections(store);
    expectProjectionsMatchFacts(db);
    const [root] = roots.values();
    store.finalizeSession({
      projectRoot: root!,
      idempotencyKey: "after-upgrade",
      title: "After the upgrade",
      summary: "Synthetic.",
      changedFiles: ["src/valve.ts"],
    });
    buildProjections(store);
    expectProjectionsMatchFacts(db);
  });
});
