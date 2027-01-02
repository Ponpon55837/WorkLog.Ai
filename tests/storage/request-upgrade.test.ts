// Migration 74: what a database holding several open requests of one scope, or a finished one left open, becomes.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataRow, ProjectDataTable } from "../../packages/core/src/index.js";
import { completeFileRequests } from "../../packages/storage/src/request-merge.js";
import type { RequestTable } from "../../packages/core/src/index.js";
import { schemaMigrationSql } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

const VERSION = 74;
const INDEXES = ["idx_metadata_backfill_requests_open", "idx_knowledge_candidate_requests_open"];
// Long past: a step that compared these with the clock would end them all.
const at = (second: number) => new Date(Date.UTC(2020, 0, 1) + second * 1000).toISOString();

/** A database as it was before the migration: the current schema without what it adds. */
function before(): { path: string; db: DatabaseSync } {
  const directory = makeTemporaryDirectory("wi-request-upgrade-");
  undo.push(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "work.sqlite");
  new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } }).close();
  const db = new DatabaseSync(path);
  undo.push(() => db.isOpen && db.close());
  // Rows stand alone here: what they cite is not what the migration reads.
  db.exec("PRAGMA foreign_keys = OFF");
  for (const index of INDEXES) db.exec(`DROP INDEX ${index}`);
  db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(VERSION);
  return { path, db };
}

/** Inserts a row, filling each required column that `values` leaves out. */
function insert(db: DatabaseSync, table: string, values: Record<string, SQLInputValue>): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
  }>;
  const row = { ...values };
  for (const { name, type, notnull, dflt_value } of columns) {
    if (row[name] === undefined && notnull && dflt_value === null)
      row[name] = type === "INTEGER" ? 0 : name.endsWith("_at") ? at(0) : `${name}-x`;
  }
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...names.map((name) => row[name]!),
  );
}

let ids = 0;
function request(db: DatabaseSync, table: RequestTable, id: string, values: Record<string, SQLInputValue>): void {
  const extra: Record<string, SQLInputValue> =
    table === "metadata_backfill_requests"
      ? { scope_type: "project", source_session_ids_json: "[]" }
      : table === "report_synthesis_requests"
        ? { scope_type: "project", period: "day", calendar_key: "k", calendar_json: "[0,1]" }
        : {};
  insert(db, table, { id, idempotency_key: `key-${(ids += 1)}`, requested_at: at(0), ...extra, ...values });
}

function candidateRequest(db: DatabaseSync, id: string, values: Record<string, SQLInputValue>): void {
  insert(db, "knowledge_candidate_requests", {
    id,
    requested_at: at(0),
    source_session_ids_json: "[]",
    ...values,
  });
}

describe("migration 74", () => {
  it("keeps the last created open request of each scope and ends the others", () => {
    const { path, db } = before();
    for (const [id, project, second, status] of [
      ["old", "p", 1, "processing"],
      ["new", "p", 2, "pending"],
      ["other", "q", 1, "pending"],
      ["all-old", null, 1, "pending"],
      ["all-new", null, 2, "pending"],
    ] as const) {
      request(db, "metadata_backfill_requests", id, { project_id: project, requested_at: at(second), status });
    }
    candidateRequest(db, "c-old", { project_id: "p", requested_at: at(1), status: "failed" });
    candidateRequest(db, "c-new", { project_id: "p", requested_at: at(2), status: "pending" });
    db.close();

    new WorkIntelligenceStore(path).close();
    const after = new DatabaseSync(path, { readOnly: true });
    undo.push(() => after.close());
    const statuses = (table: string) =>
      Object.fromEntries(
        (after.prepare(`SELECT id, status, completed_at FROM ${table}`).all() as Array<Record<string, string>>).map(
          (row) => [row.id, `${row.status}${row.completed_at === null ? "" : " dated"}`],
        ),
      );
    expect(statuses("metadata_backfill_requests")).toEqual({
      old: "failed",
      new: "pending",
      other: "pending",
      "all-old": "failed",
      "all-new": "pending",
    });
    expect(statuses("knowledge_candidate_requests")).toEqual({ "c-old": "cancelled", "c-new": "pending" });
  });

  it("completes a finished request before it picks the one that stays", () => {
    const { path, db } = before();
    // The newer request has its result already, so the older open one is the scope's open request.
    candidateRequest(db, "older", { project_id: "p", requested_at: at(1), status: "pending" });
    candidateRequest(db, "newer", { project_id: "p", requested_at: at(2), status: "processing" });
    insert(db, "knowledge_candidates", {
      id: "k",
      request_id: "newer",
      project_id: "p",
      created_at: at(3),
      kind: "gotcha",
      status: "proposed",
    });
    db.close();

    new WorkIntelligenceStore(path).close();
    const after = new DatabaseSync(path, { readOnly: true });
    undo.push(() => after.close());
    expect(
      after
        .prepare("SELECT id, status, completed_at, candidate_count FROM knowledge_candidate_requests ORDER BY id")
        .all(),
    ).toEqual([
      {
        id: "newer",
        status: "completed",
        completed_at: new Date(Date.parse(at(3)) - 1).toISOString(),
        candidate_count: 1,
      },
      { id: "older", status: "pending", completed_at: null, candidate_count: 0 },
    ]);
  });

  it("completes the same requests, at the same times, as the reading of a file does", () => {
    const { db } = before();
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % limit;
    };
    const pick = <T>(list: readonly T[]) => list[random(list.length)]!;
    const time = () => at(1 + random(100_000) / 1000);
    const tables: Array<[RequestTable, readonly string[]]> = [
      ["knowledge_candidate_requests", ["pending", "processing", "failed", "cancelled", "completed"]],
      ["report_synthesis_requests", ["pending", "processing", "failed", "cancelled", "completed"]],
      ["agent_review_requests", ["pending", "processing", "failed", "cancelled", "completed"]],
      ["outstanding_cleanup_requests", ["pending", "awaiting_review", "cancelled", "completed"]],
    ];
    for (const [table, statuses] of tables) {
      for (let index = 0; index < 60; index += 1) {
        const id = `${table}-${index}`;
        const status = pick(statuses);
        // A scope each, so that nothing is consolidated.
        const values = { project_id: `scope-${id}`, status, completed_at: status === "completed" ? at(0) : null };
        if (table === "knowledge_candidate_requests") candidateRequest(db, id, values);
        else request(db, table, id, values);
        const children = random(4);
        for (let child = 0; child < children; child += 1) {
          const childId = `${id}-${child}`;
          const concluded = random(5) > 0;
          if (table === "knowledge_candidate_requests") {
            insert(db, "knowledge_candidates", {
              id: childId,
              request_id: id,
              project_id: id,
              created_at: time(),
              kind: "gotcha",
              status: "proposed",
            });
          } else if (table === "report_synthesis_requests") {
            insert(db, "report_summaries", { id: childId, request_id: id, created_at: time(), period: "day" });
          } else if (table === "agent_review_requests") {
            insert(db, "agent_review_request_items", {
              id: childId,
              request_id: id,
              project_id: id,
              item_id: childId,
              item_kind: "decision",
              position: child,
              outcome: concluded ? "applied" : null,
              decided_at: concluded ? time() : null,
            });
          } else {
            insert(db, "outstanding_cleanup_submissions", {
              id: childId,
              request_id: id,
              created_at: time(),
              idempotency_key: childId,
            });
            insert(db, "outstanding_cleanup_request_items", {
              id: childId,
              request_id: id,
              project_id: id,
              item_id: childId,
              position: child,
              examined_submission_id: concluded ? childId : null,
            });
          }
        }
      }
    }
    const names: ProjectDataTable[] = [
      ...tables.map(([table]) => table),
      "knowledge_candidates",
      "report_summaries",
      "agent_review_request_items",
      "outstanding_cleanup_request_items",
      "outstanding_cleanup_submissions",
    ];
    const read = () =>
      Object.fromEntries(
        names.map((name) => [name, db.prepare(`SELECT * FROM ${name} ORDER BY id`).all() as ProjectDataRow[]]),
      ) as Record<ProjectDataTable, ProjectDataRow[]>;
    const expected = read();
    completeFileRequests(expected);
    // No file carries a report request, so its rule is stated here: a result proves it finished, 1 ms before the last.
    for (const row of expected.report_synthesis_requests) {
      const results = expected.report_summaries.filter((summary) => summary.request_id === row.id);
      const latest = Math.max(...results.map((summary) => Date.parse(String(summary.created_at))));
      if (row.status === "completed" || results.length === 0) continue;
      row.status = "completed";
      row.completed_at = new Date(latest - 1).toISOString();
    }
    db.exec(schemaMigrationSql(VERSION, db)!);
    const actual = read();
    let completed = 0;
    for (const [table] of tables) {
      for (const [index, row] of expected[table].entries()) {
        const emptied =
          (table === "agent_review_requests" || table === "outstanding_cleanup_requests") &&
          !["completed", "cancelled"].includes(String(row.status)) &&
          !expected[
            table === "agent_review_requests" ? "agent_review_request_items" : "outstanding_cleanup_request_items"
          ].some((item) => item.request_id === row.id);
        const got = actual[table][index]!;
        expect([got.id, got.status, got.completed_at], String(row.id)).toEqual([
          row.id,
          emptied ? "cancelled" : row.status,
          row.completed_at,
        ]);
        if (row.status === "completed" && row.completed_at !== at(0)) completed += 1;
      }
    }
    // The comparison saw completions in every table.
    expect(completed).toBeGreaterThan(20);
  });
});
