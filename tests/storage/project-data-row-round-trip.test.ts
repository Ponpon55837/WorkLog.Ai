// h(g(x)) = y: what an import into an empty database stores for a row x is x as the export masks it. Only the columns
// listed below may differ, each of them does differ here, and a wrong value in any other column is found.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_CARRIED_TABLES,
  type ProjectDataCarriedTable,
  type ProjectDataRow,
  type ProjectDataValue,
} from "../../packages/core/src/index.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { redactRow, runReadTransaction } from "../../packages/storage/src/project-data-export.js";
import { rowsOfProjects, withExportSessions } from "../../packages/storage/src/project-data-export-rows.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { seedProjectDataWorld, type SeededProjectDataWorld } from "./project-data-world.js";

type Rows = Record<ProjectDataCarriedTable, ProjectDataRow[]>;

const LATER = "2090-01-01T00:00:00.000Z";
const SECRET = ["ghp", "Ab1".repeat(12)].join("_");
const COUNTER = "this computer's own count of its writes";
const PLACE = "where the project is on this computer";
const KEY = "it answers a retry on the computer the request was made on; here it is the address of the request";
const SESSION_KEY = "here a call names it by its address; the key it was made under is kept beside it, and exported";

/** `table.column`: why the stored row does not say what the source says. */
const EXCEPTIONS: Record<string, string> = {
  "agent_review_requests.idempotency_key": KEY,
  "projects.status": "an imported project waits until a person tracks it",
  "projects.git_checkout_root": PLACE,
  "projects.follow_worktrees": PLACE,
  "projects.walk_seq": COUNTER,
  "sessions.idempotency_key": SESSION_KEY,
  "sessions.first_idempotency_key": SESSION_KEY,
  "sessions.redaction_count": "it adds what the export masked",
  "sessions.request_fingerprint": "the answer to a retry of a call made on the other computer",
  "sessions.checkout": PLACE,
  "sessions.receipt_revision": COUNTER,
  "sessions.walk_seq": COUNTER,
  "sessions.change_seq": COUNTER,
  "sessions.content_seq": COUNTER,
  "work_events.origin": "an event from a file is not one this computer saw being made",
  "evidence.walk_seq": COUNTER,
  "session_links.walk_seq": COUNTER,
  "knowledge.change_seq": COUNTER,
  "knowledge.walk_seq": COUNTER,
  "knowledge_audit.walk_seq": COUNTER,
  "knowledge_candidates.walk_seq": COUNTER,
  "knowledge_feedback.walk_seq": COUNTER,
  "knowledge_page_versions.walk_seq": COUNTER,
  "knowledge_pages.walk_seq": COUNTER,
  "knowledge_pages.reviewed_through_revision": COUNTER,
  "knowledge_pages.review_basis_json": "made anew from the page's sources as they are here",
  "knowledge_pages.source_marks_json": "made anew from the page's sources as they are here",
  "outstanding_cleanup_requests.idempotency_key": KEY,
  "outstanding_items.walk_seq": COUNTER,
  "outstanding_cleanup_requests.walk_seq": COUNTER,
  "agent_review_request_items.walk_seq": COUNTER,
};

/** Columns this world has no value for, so only the planted value below looks at them. */
const EMPTY = [
  "sessions.voided_at",
  "sessions.void_reason",
  "knowledge.last_confirmed_at",
  "knowledge.last_confirmed_session_id",
  "knowledge.review_json",
  "knowledge.convention_confirmed_at",
  "knowledge.convention_withdrawal_json",
  "knowledge_candidate_requests.failure_reason",
  "knowledge_candidates.overlaps_json",
  "outstanding_items.retired_at",
  "agent_review_requests.failure_reason",
  "agent_review_requests.completion_pages_json",
  "agent_review_request_items.knowledge_id",
];

const directory = mkdtempSync(join(tmpdir(), "wi-row-round-trip-"));
let world: SeededProjectDataWorld;
let target: WorkIntelligenceStore;
let source: Rows;
let stored: Rows;
let columns: Array<[ProjectDataCarriedTable, string]>;

/** Values the seeded world leaves empty, for one row of each table, all of one project. */
function fill(db: DatabaseSync, projectId: string, session: string): void {
  const { id: review } = db.prepare("SELECT id FROM agent_review_requests").get() as { id: string };
  const filled: Partial<Record<ProjectDataCarriedTable, Record<string, ProjectDataValue>>> = {
    projects: { repository_url: "https://example.com/a/b", git_checkout_root: "/fictional" },
    sessions: {
      external_session_id: "external",
      commit_sha: "a1".repeat(20),
      git_branch: "main",
      started_at: "2026-01-01T00:00:00.000Z",
      agent_client: "client",
      agent_model: "model",
      checkout: "main",
      title: `Title ${SECRET}`,
    },
    work_events: { details_json: '{"a":1}' },
    raw_snapshots: { source_path: "/tmp/fictional" },
    evidence: { voided_at: LATER, void_reason: "wrong", state_changed_at: LATER },
    session_verification_updates: { previous_json: '{"status":"unknown","summary":"Before"}' },
    session_links: { removed_at: LATER, changed_at: LATER },
    session_decisions: {
      reviewed_by: "user",
      review_reason: "said",
      retired_at: LATER,
      review_request_id: review,
      left_json: '{"items":[null],"rule":true}',
    },
    knowledge_pages: {
      sourced_through: LATER,
      reviewed_through_revision: 99,
      checked_through_session_id: session,
      covered_through_session_id: session,
    },
    knowledge_page_versions: {
      idempotency_key: "page-key",
      read_from_completed_at: LATER,
      read_from_session_id: session,
    },
    knowledge_page_update_requests: { answered_by: "answer" },
    session_diagrams: { voided_at: LATER, void_reason: "wrong" },
    knowledge_feedback: { reversed_at: LATER },
    knowledge_candidate_requests: { started_at: LATER, completed_at: LATER },
    knowledge_candidates: { reviewed_by: "user", review_reason: "said", review_request_id: review },
    agent_review_requests: { started_at: LATER },
    agent_review_request_items: { overturned_at: LATER },
  };
  const writeAll = () => {
    for (const [table, values] of Object.entries(filled)) {
      const set = Object.keys(values).map((column) => `${column} = ?`);
      const { where, values: bound } = rowsOfProjects(table as ProjectDataCarriedTable, [projectId]);
      db.prepare(`UPDATE ${table} SET ${set.join(", ")} WHERE id = (SELECT MIN(id) FROM ${table} WHERE ${where})`).run(
        ...Object.values(values),
        ...bound,
      );
    }
  };
  runReadTransaction(db, () => withExportSessions(db, [projectId], writeAll));
}

const rowsOf = (db: DatabaseSync): Rows =>
  Object.fromEntries(
    PROJECT_DATA_CARRIED_TABLES.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]),
  ) as Rows;

/** The columns in which a stored row is not the source row as the export masks it. */
function differences(after: Rows): string[] {
  const found = new Set<string>();
  for (const table of PROJECT_DATA_CARRIED_TABLES) {
    const arrived = new Map(after[table].map((row) => [row.id, row]));
    for (const row of source[table]) {
      const { row: expected } = redactRow(table, row, redactArchitectureDiagramSource);
      for (const [column, value] of Object.entries(expected))
        if (arrived.get(row.id)?.[column] !== value) found.add(`${table}.${column}`);
    }
  }
  return [...found].sort();
}

beforeAll(() => {
  world = seedProjectDataWorld(directory);
  // A project has one of the two grants, so the other project has the second.
  world.store.databaseHandle.prepare("UPDATE projects SET follow_worktrees = 1 WHERE id = ?").run(world.projectIds[1]);
  fill(world.store.databaseHandle, world.projectIds[0], world.sessionIds[0][0]);
  target = new WorkIntelligenceStore(":memory:");
  const bundle = world.store.exportProjectData({ projectIds: world.projectIds });
  expect(target.importProjectData({ bundle }).conflictDetails).toEqual([]);
  source = rowsOf(world.store.databaseHandle);
  stored = rowsOf(target.databaseHandle);
  columns = PROJECT_DATA_CARRIED_TABLES.flatMap((table) =>
    Object.keys(source[table][0]!).map((column): [ProjectDataCarriedTable, string] => [table, column]),
  );
});
afterAll(() => {
  world.store.close();
  target.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("a row that went through a file", () => {
  it("is there once, for every row of every kind", () => {
    const ids = (rows: Rows) => PROJECT_DATA_CARRIED_TABLES.map((table) => [table, rows[table].map(({ id }) => id)]);
    expect(ids(stored)).toEqual(ids(source));
    expect(PROJECT_DATA_CARRIED_TABLES.filter((table) => source[table].length === 0)).toEqual([]);
  });

  it("says what it said, but in the columns listed here", () => {
    expect(differences(stored)).toEqual(Object.keys(EXCEPTIONS).sort());
  });

  it("has a value here in every column, but in those listed as empty", () => {
    const empty = columns.filter(([table, column]) => source[table].every((row) => row[column] === null));
    expect(empty.map(([table, column]) => `${table}.${column}`).filter((name) => !(name in EXCEPTIONS))).toEqual(EMPTY);
  });

  it("is found to differ when any one column that is not listed is stored wrong", () => {
    const listed = differences(stored);
    const planted = columns.filter(([table, column]) => column !== "id" && !(`${table}.${column}` in EXCEPTIONS));
    const found = planted.map(([table, column]) => {
      const [first, ...others] = stored[table];
      return differences({ ...stored, [table]: [{ ...first!, [column]: "planted" }, ...others] }).filter(
        (name) => !listed.includes(name),
      );
    });
    expect(found).toEqual(planted.map(([table, column]) => [`${table}.${column}`]));
  });
});
