// Every exported column of every table: what becomes of a local value that an import replaces. The list below is typed
// and compared with the column list of the product, and each free value is then really replaced by an import and looked
// for in the whole database, so neither a new column nor a wrong claim passes.
import { copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_CARRIED_TABLES,
  type ProjectDataCarriedTable,
} from "../../packages/core/src/index.js";
import { VERSION_TIME_FIELDS } from "../../packages/storage/src/version-rank.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { seedProjectDataWorld } from "./project-data-world.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/**
 * own      the write that made the value left it in a history that stays (verification updates, notes of a correction,
 *          knowledge_audit, void_audit, page versions, item events, a kept row)
 * import   that write may leave none, so the import notes the value it replaces
 * none     a person or an Agent wrote it and nothing keeps it: the open list
 * fixed    no write of the product changes it after the row is made, so two copies cannot differ in it
 * local    the import leaves this computer's value (or joins both)
 * derived  a time, a place, a count or the state of a request: it follows from other facts
 */
type Fate = "own" | "import" | "none" | "fixed" | "local" | "derived";
type Columns = typeof PROJECT_DATA_EXPORT_COLUMNS;
type Fates = { [T in ProjectDataCarriedTable]?: Record<Exclude<Columns[T][number], "id" | "project_id">, Fate> };

const FATES = {
  sessions: {
    external_session_id: "none",
    idempotency_key: "fixed",
    title: "import",
    summary: "import",
    work_summary_json: "import",
    status: "fixed",
    execution_status: "fixed",
    completed_at: "import",
    created_at: "fixed",
    commit_sha: "import",
    git_branch: "import",
    changed_files_json: "none",
    changed_files_provenance_json: "none",
    changed_file_changes_json: "none",
    changed_files_confirmed: "none",
    redaction_count: "derived",
    verification_json: "own",
    voided_at: "derived",
    void_reason: "own",
    started_at: "import",
    updated_at: "derived",
    content_updated_at: "derived",
    agent_client: "none",
    agent_model: "none",
    vv: "derived",
  },
  evidence: {
    session_id: "fixed",
    kind: "fixed",
    reference: "fixed",
    summary: "own",
    captured_at: "fixed",
    voided_at: "derived",
    void_reason: "own",
    state_changed_at: "derived",
    vv: "derived",
  },
  session_links: {
    session_id: "fixed",
    related_session_id: "fixed",
    relation: "none",
    source: "derived",
    created_at: "fixed",
    removed_at: "none",
    changed_at: "derived",
    vv: "derived",
  },
  knowledge: {
    session_id: "fixed",
    idempotency_key: "fixed",
    kind: "own",
    title: "own",
    body: "own",
    tags_json: "own",
    references_json: "own",
    status: "own",
    created_at: "fixed",
    updated_at: "derived",
    applies_to_json: "own",
    last_confirmed_at: "derived",
    last_confirmed_session_id: "derived",
    supersedes_id: "fixed",
    review_json: "derived",
    convention_confirmed_at: "own",
    convention_withdrawal_json: "derived",
    vv: "derived",
  },
  session_decisions: {
    session_id: "fixed",
    position: "derived",
    text: "none",
    origin: "none",
    review_status: "none",
    reviewed_at: "derived",
    knowledge_id: "none",
    reviewed_by: "none",
    review_reason: "none",
    review_request_id: "none",
    retired_at: "derived",
    left_json: "none",
    vv: "derived",
  },
  knowledge_pages: {
    slug: "fixed",
    title: "none",
    question: "none",
    sections_json: "own",
    version: "derived",
    sourced_through: "derived",
    last_author: "own",
    checked_through_session_id: "derived",
    created_at: "fixed",
    updated_at: "derived",
    covered_through_completed_at: "derived",
    covered_through_session_id: "derived",
    vv: "derived",
  },
  // Both copies' answers join to the smaller one.
  knowledge_page_update_requests: { page_id: "fixed", requested_at: "fixed", answered_by: "local" },
  session_diagrams: {
    session_id: "fixed",
    idempotency_key: "fixed",
    title: "none",
    kind: "none",
    format_version: "none",
    source: "none",
    created_at: "fixed",
    voided_at: "derived",
    void_reason: "none",
    state_changed_at: "derived",
    vv: "derived",
  },
  knowledge_feedback: {
    knowledge_id: "fixed",
    session_id: "fixed",
    kind: "fixed",
    occurred_at: "derived",
    reversed_at: "derived",
    seen_json: "local",
  },
  knowledge_candidate_requests: {
    status: "derived",
    requested_at: "derived",
    started_at: "derived",
    completed_at: "derived",
    failure_reason: "derived",
    source_session_ids_json: "fixed",
    candidate_count: "derived",
  },
  knowledge_candidates: {
    request_id: "fixed",
    session_id: "fixed",
    kind: "fixed",
    title: "fixed",
    body: "fixed",
    tags_json: "fixed",
    references_json: "fixed",
    applies_to_json: "fixed",
    rationale: "fixed",
    status: "none",
    knowledge_id: "none",
    created_at: "fixed",
    decided_at: "derived",
    overlaps_json: "local",
    reviewed_by: "none",
    review_reason: "none",
    review_request_id: "none",
    vv: "derived",
  },
  outstanding_items: {
    source_session_id: "fixed",
    position: "derived",
    text: "own",
    status: "own",
    created_at: "fixed",
    updated_at: "derived",
    retired_at: "derived",
    vv: "derived",
  },
  outstanding_cleanup_requests: {
    idempotency_key: "fixed",
    status: "derived",
    requested_at: "derived",
    completed_at: "derived",
    item_count: "derived",
  },
  outstanding_cleanup_request_items: {
    request_id: "fixed",
    item_id: "fixed",
    source_session_id: "fixed",
    position: "fixed",
    text: "fixed",
    item_updated_at: "fixed",
    source_updated_at: "fixed",
    source_fingerprint: "fixed",
    source_completed_at: "fixed",
    examined_submission_id: "derived",
  },
  outstanding_cleanup_proposals: {
    request_id: "fixed",
    request_item_id: "fixed",
    submission_id: "fixed",
    target_status: "fixed",
    reason: "fixed",
    review_status: "fixed",
    created_at: "fixed",
    decided_at: "fixed",
    kind: "fixed",
    evidence_count: "fixed",
  },
  agent_review_requests: {
    idempotency_key: "fixed",
    status: "derived",
    requested_at: "derived",
    started_at: "derived",
    completed_at: "derived",
    failure_reason: "derived",
    item_count: "fixed",
    omitted_count: "fixed",
    completion_pages_json: "derived",
  },
  agent_review_request_items: {
    request_id: "fixed",
    item_kind: "fixed",
    item_id: "fixed",
    source_session_id: "fixed",
    position: "fixed",
    fingerprint: "fixed",
    submission_id: "none",
    verdict: "none",
    outcome: "none",
    reason: "none",
    knowledge_id: "none",
    decided_at: "derived",
    overturned_at: "derived",
    decision_sequence: "derived",
  },
} as const satisfies Fates;

/** Tables whose stored rows an import leaves alone: another copy under the same id is reported, never written. */
const NEVER_UPDATED = [
  "projects",
  "work_events",
  "raw_snapshots",
  "void_audit",
  "session_verification_updates",
  // Its version numbers are dealt again; no text of a version is.
  "knowledge_page_versions",
  "knowledge_audit",
  "session_summary_updates",
  "session_work_summary_updates",
  "outstanding_item_events",
  "outstanding_cleanup_submissions",
  "outstanding_cleanup_proposal_evidence",
  "agent_review_submissions",
] as const satisfies readonly ProjectDataCarriedTable[];

type Marked = Partial<Record<ProjectDataCarriedTable, Record<string, (mark: string) => SQLInputValue>>>;
const json = (value: unknown) => JSON.stringify(value);
const COMMITS: Record<string, string> = { old: "a1".repeat(20), new: "b2".repeat(20) };
const said = (mark: string) => `${mark} value`;

/**
 * One value per column of free text that an import has to keep or that nothing keeps, put into the row without the write of
 * the product, so without the history that write leaves: what the other test file reads is not looked for here.
 */
const MARKED: Marked = {
  sessions: {
    external_session_id: said,
    title: said,
    summary: said,
    work_summary_json: (mark) =>
      json({ outcomes: [said(mark)], scope: [], decisions: [], verification: [], nextSteps: [] }),
    commit_sha: (mark) => COMMITS[mark.split("-")[0]!]!,
    git_branch: (mark) => `${mark}/branch`,
    changed_files_json: (mark) => json([`${mark}.ts`]),
    changed_files_provenance_json: (mark) => json([{ path: `${mark}.ts`, sources: ["agent_reported"] }]),
    changed_file_changes_json: (mark) => json([{ path: `${mark}.ts`, change: "modified" }]),
    agent_client: said,
    agent_model: said,
  },
  session_decisions: { review_reason: said },
  knowledge_pages: { title: said, question: said },
  session_diagrams: {
    title: said,
    source: (mark) => json({ version: 1, nodes: [{ id: "entry", label: said(mark) }] }),
  },
  knowledge_candidates: { title: said, body: said, rationale: said, review_reason: said },
};

let directory: string;
let source: string;
let copies = 0;

beforeAll(() => {
  directory = makeTemporaryDirectory("wi-overwritten-columns-");
  seedProjectDataWorld(directory).store.close();
  source = join(directory, "source.sqlite");
  const db = new DatabaseSync(source);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** A copy of the world whose row `id` of `table` was given the values of each mark in turn, the last dated `at`. */
function computer(table: ProjectDataCarriedTable, id: string, marks: readonly string[], at?: string) {
  const path = join(directory, `copy-${copies++}.sqlite`);
  copyFileSync(source, path);
  const db = new DatabaseSync(path);
  const times =
    at === undefined
      ? []
      : [[VERSION_TIME_FIELDS[table]!.filter((field) => field !== "voided_at").at(-1)!, at] as const];
  for (const mark of marks) {
    const values = Object.entries(MARKED[table]!).map(
      ([column, value]) => [column, value(`${mark}-${column}`)] as const,
    );
    const set = [...values, ...times];
    db.prepare(`UPDATE ${table} SET ${set.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`).run(
      ...set.map(([, value]) => value),
      id,
    );
  }
  db.close();
  return { path, store: new WorkIntelligenceStore(path) };
}

/** The tables whose rows hold `text`. */
function tablesHolding(db: DatabaseSync, text: string): string[] {
  return PROJECT_DATA_CARRIED_TABLES.filter((table) =>
    JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()).includes(text),
  );
}

const sorted = (values: readonly string[]) => [...values].sort();

describe("what becomes of a value an import replaces", () => {
  it("puts every exported column of every table on the list", () => {
    expect(sorted([...Object.keys(FATES), ...NEVER_UPDATED])).toEqual(sorted(PROJECT_DATA_CARRIED_TABLES));
    for (const [table, fates] of Object.entries(FATES)) {
      const columns: readonly string[] = PROJECT_DATA_EXPORT_COLUMNS[table as ProjectDataCarriedTable];
      expect(
        sorted(["id", ...(columns.includes("project_id") ? ["project_id"] : []), ...Object.keys(fates)]),
        table,
      ).toEqual(sorted(columns));
    }
    // A table whose rows have versions can be updated, so it is not among the ones left alone.
    expect(NEVER_UPDATED.filter((table) => table in VERSION_TIME_FIELDS)).toEqual([]);
  });

  it.each(Object.keys(MARKED) as ProjectDataCarriedTable[])("%s: each value is where the list says", (table) => {
    const world = new DatabaseSync(source);
    // The seeded Knowledge that replaces another would bring its chain; the one alone is enough.
    const { id } = world
      .prepare(
        `SELECT id FROM ${table} ORDER BY ${table === "knowledge" ? "supersedes_id IS NOT NULL, session_id" : "id"} LIMIT 1`,
      )
      .get() as { id: string };
    world.close();
    const here = computer(table, id, ["old"]);
    const there = computer(table, id, ["old", "new"], "2090-01-01T00:00:00.000Z");
    const bundle = there.store.exportProjectData(everyProject(there.store));
    const result = here.store.importProjectData({ bundle, strategy: "newer-wins" });
    expect(result.updates[table], JSON.stringify(result.conflictGroups)).toBe(1);
    here.store.close();
    there.store.close();

    const db = new DatabaseSync(here.path);
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown>;
    const fates: Record<string, Fate> = FATES[table as keyof typeof FATES];
    const found = Object.entries(MARKED[table]!).map(([column, value]) => {
      const old = String(value(`old-${column}`));
      const needle = column === "commit_sha" ? old : `old-${column}`;
      expect(row[column], column).not.toBe(old);
      return [column, tablesHolding(db, needle).length > 0];
    });
    db.close();
    expect(Object.fromEntries(found)).toEqual(
      Object.fromEntries(
        Object.keys(MARKED[table]!).map((column) => [column, ["own", "import"].includes(fates[column]!)]),
      ),
    );
  });
});
