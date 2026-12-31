import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { PROJECT_DATA_CARRIED_TABLES, type ProjectDataCarriedTable } from "../../packages/core/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import {
  emptiesWithTarget,
  FIELD_TARGETS,
  PROJECT_DATA_FIELDS,
} from "../../packages/storage/src/project-data-fields.js";

/** Columns whose target has no foreign key, so the schema cannot say it. */
const WITHOUT_FOREIGN_KEY = [
  "agent_review_request_items.source_session_id sessions names",
  "knowledge.last_confirmed_session_id sessions derived",
  "knowledge.supersedes_id knowledge ref",
  "outstanding_item_events.actor_session_id sessions names",
  "void_audit.session_id sessions parent",
];

/**
 * Of each column that an import does not compare as content: can a person or an Agent change it by itself, and must
 * another computer hear of it?
 *
 * - `once`: no. It is given when the row is made, and nothing writes it again.
 * - `with`: no. It is only written beside a column that is compared, which tells the other computer.
 * - `derived`: no. It is computed from rows that travel by themselves.
 * - `here`: yes, and each computer has its own.
 * - `joined`: yes, and an import joins the two values by a rule of its own.
 * - `choice`: yes, and it is counted and compared like content, but for an emptied column.
 */
type Answer = "once" | "with" | "derived" | "here" | "joined" | "choice";
const ANSWERS: Partial<Record<ProjectDataCarriedTable, Record<string, Answer>>> = {
  projects: {
    name: "here",
    root_path: "here",
    status: "here",
    repository_url: "here",
    last_ingested_at: "here",
    created_at: "once",
    updated_at: "here",
  },
  sessions: {
    // The client's own name of the conversation, given with the finalize that writes the content.
    external_session_id: "with",
    created_at: "once",
    // Every link and receipt of the Session moves it too.
    updated_at: "here",
    // Stamped after each write of the content.
    content_updated_at: "derived",
    redaction_count: "derived",
  },
  work_events: { occurred_at: "once" },
  // The path is mapped to this computer's folder.
  raw_snapshots: { source_path: "here", captured_at: "once" },
  evidence: { captured_at: "once", state_changed_at: "with" },
  void_audit: { target_id: "once", occurred_at: "once" },
  session_verification_updates: { created_at: "once" },
  session_links: { created_at: "once" },
  knowledge: {
    session_id: "once",
    supersedes_id: "once",
    // From the reports in `knowledge_feedback`.
    last_confirmed_at: "derived",
    last_confirmed_session_id: "derived",
    review_json: "derived",
    // A person's word on the rule, taken where this computer has none (`weighConventions`).
    convention_confirmed_at: "joined",
    convention_withdrawal_json: "joined",
    created_at: "once",
    updated_at: "with",
  },
  session_decisions: {
    knowledge_id: "choice",
    // Which request gave the verdict: `reviewed_by` and `review_status` say the verdict.
    review_request_id: "with",
    // The list in the Session's summary says them (`planDecisionSets`).
    position: "derived",
    text: "derived",
    retired_at: "derived",
  },
  knowledge_pages: {
    // The newest row of `knowledge_page_versions`.
    sections_json: "derived",
    version: "derived",
    sourced_through: "derived",
    last_author: "derived",
    // How far the page was reviewed (`PageImport`).
    checked_through_session_id: "joined",
    covered_through_session_id: "joined",
    covered_through_completed_at: "joined",
    slug: "once",
    created_at: "once",
    updated_at: "joined",
  },
  knowledge_page_update_requests: { requested_at: "once" },
  knowledge_page_versions: {
    read_from_session_id: "once",
    read_from_completed_at: "once",
    // Numbered again by time where two computers gave the same number.
    version: "joined",
    created_at: "once",
  },
  session_diagrams: { created_at: "once", state_changed_at: "with" },
  knowledge_audit: { sequence: "once", occurred_at: "once" },
  knowledge_feedback: { occurred_at: "with" },
  knowledge_candidate_requests: {
    candidate_count: "derived",
    requested_at: "once",
    started_at: "with",
    completed_at: "with",
  },
  knowledge_candidates: {
    session_id: "once",
    knowledge_id: "choice",
    review_request_id: "with",
    // The Knowledge of this computer that the candidate resembled when it was proposed.
    overlaps_json: "once",
    created_at: "once",
    decided_at: "with",
  },
  session_summary_updates: { created_at: "once" },
  session_work_summary_updates: { created_at: "once" },
  outstanding_items: {
    // The list in the Session's summary says them (`planItemSets`).
    position: "derived",
    text: "derived",
    retired_at: "derived",
    created_at: "once",
    updated_at: "with",
  },
  outstanding_item_events: { actor_session_id: "once", created_at: "once" },
  outstanding_cleanup_requests: { item_count: "once", requested_at: "once", completed_at: "with" },
  outstanding_cleanup_submissions: { created_at: "once" },
  outstanding_cleanup_request_items: {
    item_updated_at: "once",
    source_updated_at: "once",
    source_completed_at: "once",
  },
  // `evidence_count` is given with the submission; a copy upgraded after a deletion counted fewer.
  outstanding_cleanup_proposals: { created_at: "once", decided_at: "with", evidence_count: "joined" },
  outstanding_cleanup_proposal_evidence: { session_updated_at: "once", session_completed_at: "once" },
  agent_review_requests: {
    item_count: "once",
    omitted_count: "once",
    requested_at: "once",
    started_at: "with",
    completed_at: "with",
  },
  agent_review_submissions: { created_at: "once" },
  agent_review_request_items: {
    item_id: "once",
    source_session_id: "once",
    submission_id: "with",
    knowledge_id: "with",
    decided_at: "with",
    // The copy written later is taken whole (`requestMerge`).
    overturned_at: "joined",
  },
};

const STORAGE = join(import.meta.dirname, "../../packages/storage/src");
/** What a value put there by an import, a restore, the upgrade or a deletion is: no person's change. */
const NOT_A_CHANGE = /^(project-data-|schema-migrations|backup|session-deletion|project-deletion|stored-time-)/;

/** Per table, the columns each UPDATE of the services writes together. */
function writtenTogether(): Map<string, string[][]> {
  const writes = new Map<string, string[][]>();
  for (const file of readdirSync(STORAGE, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || NOT_A_CHANGE.test(file)) continue;
    const text = readFileSync(join(STORAGE, file), "utf8");
    for (const [, table, set] of text.matchAll(/UPDATE\s+(?:OR \w+\s+)?(\w+)\s+SET\s+(.*?)(?:\bWHERE\b|`|")/gs)) {
      const columns = [...set!.matchAll(/(?:^|,)\s*(\w+)\s*=/g)].map(([, column]) => column!);
      writes.set(table!, [...(writes.get(table!) ?? []), columns]);
    }
  }
  return writes;
}

describe("the field table", () => {
  const db = new DatabaseSync(":memory:");
  initializeWorkIntelligenceDatabase(db, ":memory:");
  const foreignKeys = PROJECT_DATA_CARRIED_TABLES.flatMap((table) =>
    (
      db
        .prepare(
          `SELECT "from" AS column, "table" AS target, on_delete FROM pragma_foreign_key_list('${table}') WHERE "to" = 'id'`,
        )
        .all() as Array<{ column: string; target: string; on_delete: string }>
    )
      // `to = 'id'` drops the other columns of a composite key; the project has a kind of its own.
      .filter(({ column }) => column !== "project_id")
      .map((key) => ({ table, ...key })),
  );

  it("classifies every table a file carries", () => {
    expect(Object.keys(PROJECT_DATA_FIELDS).sort()).toEqual([...PROJECT_DATA_CARRIED_TABLES].sort());
  });

  it("names exactly the targets the foreign keys name, and the ones without a key", () => {
    const listed = FIELD_TARGETS.map(({ table, column, target }) => `${table}.${column} ${target}`);
    const keyed = foreignKeys.map(({ table, column, target }) => `${table}.${column} ${target}`);
    const unkeyed = WITHOUT_FOREIGN_KEY.map((line) => line.replace(/ \w+$/, ""));
    expect([...listed].sort()).toEqual([...new Set([...keyed, ...unkeyed])].sort());
    const kinds = FIELD_TARGETS.map(({ table, column, target, kind }) => `${table}.${column} ${target} ${kind}`);
    expect(kinds).toEqual(expect.arrayContaining(WITHOUT_FOREIGN_KEY));
  });

  it("calls a column a parent when its target's deletion takes the row, and a reference when it empties it", () => {
    const kinds = new Map(FIELD_TARGETS.map(({ table, column, kind }) => [`${table}.${column}`, kind]));
    const wrong = foreignKeys.filter(({ table, column, on_delete }) => {
      const kind = kinds.get(`${table}.${column}`);
      // A review item keeps the id of the Knowledge it became, for its history.
      if (table === "agent_review_request_items" && column === "knowledge_id") return kind !== "names";
      return on_delete === "SET NULL" ? !kind || !emptiesWithTarget(kind) : kind !== "parent";
    });
    expect(wrong).toEqual([]);
  });

  it("says of every column that is not compared whether anyone changes it alone, and how another computer hears", () => {
    const compared = new Set(["id", "project", "parent", "content", "state", "version"]);
    const open = Object.entries(PROJECT_DATA_FIELDS).flatMap(([table, fields]) =>
      Object.entries(fields as Record<string, string | { kind: string }>).flatMap(([column, field]) =>
        compared.has(typeof field === "string" ? field : field.kind) ? [] : [`${table}.${column}`],
      ),
    );
    const answered = Object.entries(ANSWERS).flatMap(([table, columns]) =>
      Object.keys(columns).map((column) => `${table}.${column}`),
    );
    expect(answered.sort()).toEqual(open.sort());
    const choices = Object.entries(ANSWERS).flatMap(([table, columns]) =>
      Object.entries(columns).flatMap(([column, answer]) => (answer === "choice" ? [`${table}.${column}`] : [])),
    );
    expect(choices).toEqual(
      FIELD_TARGETS.filter(({ kind }) => kind === "choice").map(({ table, column }) => `${table}.${column}`),
    );
  });

  it("writes a column answered `once` never again, and one answered `with` never without a compared one", () => {
    const writes = writtenTogether();
    const wrong = Object.entries(ANSWERS).flatMap(([table, columns]) => {
      const fields: Readonly<Record<string, unknown>> = PROJECT_DATA_FIELDS[table as ProjectDataCarriedTable];
      const compared = (column: string) => ["content", "state"].includes(String(fields[column]));
      return Object.entries(columns).flatMap(([column, answer]) =>
        (writes.get(table) ?? [])
          .filter((written) => written.includes(column))
          .filter((written) => answer === "once" || (answer === "with" && !written.some(compared)))
          .map((written) => `${table}: ${written.join(", ")} (${column} is \`${answer}\`)`),
      );
    });
    expect(wrong).toEqual([]);
  });
});
