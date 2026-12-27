// Every exported column of every table: what becomes of a local value that an import replaces. The list below is typed
// and compared with the column list of the product, and each free value is then really replaced by an import and looked
// for in the whole database, so neither a new column nor a wrong claim passes.
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_TABLES,
  type ProjectDataTable,
} from "../../packages/core/src/index.js";
import { VERSION_TIME_FIELDS } from "../../packages/storage/src/version-rank.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { seedProjectDataWorld } from "./project-data-world.js";

/**
 * own      the write that made the value left it in a history that stays (void_audit, page versions, item events, a kept row)
 * import   the import writes it to the history of that value
 * none     a person or an Agent wrote it and nothing keeps it: the open list
 * fixed    no write of the product changes it after the row is made, so two copies cannot differ in it
 * local    the import leaves this computer's value (or joins both)
 * derived  a time, a place, a count or the state of a request: it follows from other facts
 */
type Fate = "own" | "import" | "none" | "fixed" | "local" | "derived";
type Columns = typeof PROJECT_DATA_EXPORT_COLUMNS;
type Fates = { [T in ProjectDataTable]?: Record<Exclude<Columns[T][number], "id" | "project_id">, Fate> };

const FATES = {
  sessions: {
    external_session_id: "fixed",
    idempotency_key: "fixed",
    title: "import",
    summary: "none",
    work_summary_json: "none",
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
    verification_json: "import",
    voided_at: "derived",
    void_reason: "own",
    started_at: "import",
    updated_at: "derived",
    content_updated_at: "derived",
    agent_client: "fixed",
    agent_model: "fixed",
  },
  evidence: {
    session_id: "fixed",
    kind: "fixed",
    reference: "fixed",
    summary: "import",
    captured_at: "fixed",
    voided_at: "derived",
    void_reason: "own",
    state_changed_at: "derived",
  },
  session_links: {
    session_id: "fixed",
    related_session_id: "fixed",
    relation: "none",
    source: "derived",
    created_at: "fixed",
    removed_at: "none",
    changed_at: "derived",
  },
  knowledge: {
    session_id: "fixed",
    idempotency_key: "fixed",
    kind: "import",
    title: "import",
    body: "import",
    tags_json: "import",
    references_json: "import",
    status: "import",
    created_at: "fixed",
    updated_at: "derived",
    applies_to_json: "import",
    last_confirmed_at: "derived",
    last_confirmed_session_id: "derived",
    supersedes_id: "fixed",
    review_json: "derived",
    convention_confirmed_at: "import",
    convention_withdrawal_json: "derived",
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
  },
  knowledge_pages: {
    slug: "fixed",
    title: "none",
    question: "none",
    sections_json: "own",
    version: "derived",
    sourced_through: "derived",
    update_requested_at: "derived",
    last_author: "own",
    checked_through_session_id: "derived",
    created_at: "fixed",
    updated_at: "derived",
    covered_through_completed_at: "derived",
    covered_through_session_id: "derived",
  },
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
  },
  report_synthesis_requests: {
    idempotency_key: "fixed",
    scope_type: "fixed",
    period: "fixed",
    range_from: "fixed",
    range_to: "fixed",
    time_zone: "fixed",
    calendar_json: "fixed",
    calendar_key: "fixed",
    status: "derived",
    requested_at: "derived",
    started_at: "derived",
    completed_at: "derived",
    failure_reason: "derived",
    source_session_ids_json: "fixed",
  },
  attention_preferences: {
    kind: "local",
    source_id: "local",
    source_revision: "local",
    state: "local",
    snoozed_until: "local",
    revision: "local",
    updated_at: "local",
  },
  report_summaries: {
    request_id: "fixed",
    period: "fixed",
    range_from: "fixed",
    range_to: "fixed",
    title: "fixed",
    executive_summary: "fixed",
    themes_json: "fixed",
    highlights_json: "fixed",
    verification_json: "fixed",
    comparison_json: "fixed",
    risks_json: "fixed",
    decisions_json: "fixed",
    next_steps_json: "fixed",
    source_session_ids_json: "fixed",
    generated_by_agent: "fixed",
    generated_by_model: "fixed",
    prompt_version: "fixed",
    created_at: "fixed",
    calendar_key: "fixed",
  },
  metadata_backfill_requests: {
    idempotency_key: "fixed",
    scope_type: "fixed",
    status: "derived",
    requested_at: "derived",
    started_at: "derived",
    completed_at: "derived",
    failure_reason: "derived",
    source_session_ids_json: "fixed",
  },
  outstanding_items: {
    source_session_id: "fixed",
    position: "derived",
    text: "own",
    status: "own",
    created_at: "fixed",
    updated_at: "derived",
    retired_at: "derived",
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
  "report_presentations",
  "session_summary_updates",
  "session_work_summary_updates",
  "outstanding_item_events",
  "outstanding_cleanup_submissions",
  "outstanding_cleanup_proposal_evidence",
  "agent_review_submissions",
  "report_summary_replacements",
] as const satisfies readonly ProjectDataTable[];

type Marked = Partial<Record<ProjectDataTable, Record<string, (mark: string) => SQLInputValue>>>;
const json = (value: unknown) => JSON.stringify(value);
const COMMITS: Record<string, string> = { old: "a1".repeat(20), new: "b2".repeat(20) };
const said = (mark: string) => `${mark} value`;
const listed = (mark: string) => json([said(mark)]);

/** One replaceable value per column that holds free text; every other column of these tables is a key, a word of a list or a time. */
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
    changed_files_provenance_json: (mark) => json([{ path: `${mark}.ts`, source: "agent_reported" }]),
    changed_file_changes_json: (mark) => json([{ path: `${mark}.ts`, change: "modified" }]),
    verification_json: (mark) => json({ status: "passed", summary: said(mark) }),
    agent_client: said,
    agent_model: said,
  },
  evidence: { summary: said },
  knowledge: {
    title: said,
    body: said,
    tags_json: listed,
    references_json: listed,
    applies_to_json: (mark) => json([`${mark}/file.ts`]),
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
  directory = mkdtempSync(join(tmpdir(), "wi-overwritten-columns-"));
  seedProjectDataWorld(directory).store.close();
  source = join(directory, "source.sqlite");
  const db = new DatabaseSync(source);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** A copy of the world whose row `id` of `table` holds `mark`ed values, its version moved to `at`. */
function computer(table: ProjectDataTable, id: string, mark: string, at?: string) {
  const path = join(directory, `copy-${copies++}.sqlite`);
  copyFileSync(source, path);
  const db = new DatabaseSync(path);
  const values = Object.entries(MARKED[table]!).map(([column, value]) => [column, value(`${mark}-${column}`)] as const);
  const times =
    at === undefined
      ? []
      : [[VERSION_TIME_FIELDS[table]!.filter((field) => field !== "voided_at").at(-1)!, at] as const];
  const set = [...values, ...times];
  db.prepare(`UPDATE ${table} SET ${set.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`).run(
    ...set.map(([, value]) => value),
    id,
  );
  db.close();
  return { path, store: new WorkIntelligenceStore(path) };
}

/** The tables whose rows hold `text`. */
function tablesHolding(db: DatabaseSync, text: string): string[] {
  return PROJECT_DATA_TABLES.filter((table) =>
    JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()).includes(text),
  );
}

const sorted = (values: readonly string[]) => [...values].sort();

describe("what becomes of a value an import replaces", () => {
  it("puts every exported column of every table on the list", () => {
    expect(sorted([...Object.keys(FATES), ...NEVER_UPDATED])).toEqual(sorted(PROJECT_DATA_TABLES));
    for (const [table, fates] of Object.entries(FATES)) {
      const columns: readonly string[] = PROJECT_DATA_EXPORT_COLUMNS[table as ProjectDataTable];
      expect(
        sorted(["id", ...(columns.includes("project_id") ? ["project_id"] : []), ...Object.keys(fates)]),
        table,
      ).toEqual(sorted(columns));
    }
    // A table whose rows have versions can be updated, so it is not among the ones left alone.
    expect(NEVER_UPDATED.filter((table) => table in VERSION_TIME_FIELDS)).toEqual([]);
  });

  it.each(Object.keys(MARKED) as ProjectDataTable[])("%s: each value is where the list says", (table) => {
    const world = new DatabaseSync(source);
    // The seeded Knowledge that replaces another would bring its chain; the one alone is enough.
    const { id } = world
      .prepare(
        `SELECT id FROM ${table} ORDER BY ${table === "knowledge" ? "supersedes_id IS NOT NULL, session_id" : "id"} LIMIT 1`,
      )
      .get() as { id: string };
    world.close();
    const here = computer(table, id, "old");
    const there = computer(table, id, "new", "2090-01-01T00:00:00.000Z");
    const bundle = there.store.exportProjectData({ type: "all" });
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
