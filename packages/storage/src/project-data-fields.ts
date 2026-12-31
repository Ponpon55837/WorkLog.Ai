import type { PROJECT_DATA_EXPORT_COLUMNS, ProjectDataCarriedTable } from "@work-intelligence/core";

/**
 * What a column of a table that a file carries is:
 *
 * - `id`, `project`: the row's identity and the project it belongs to (the file's own id; an import may map it).
 * - `parent`: the row goes when the target goes.
 * - `ref`: the target's permanent deletion empties the column and the row stays.
 * - `choice`: a `ref` that a person or an Agent chooses: another target is another content, an emptied column is not.
 * - `names`: says the id of another row; the row neither belongs to it nor loses the column with it.
 * - `content`: another value is another content.
 * - `state`: a state kept as a time; content only by whether there is one.
 * - `place`: where the owning Session's list puts the row.
 * - `time`: when something was written; not content.
 * - `local`: this computer's own; a file's value is not taken.
 * - `mark`: a person's word on the row; not content, and taken only where this computer has none (`weighConventions`).
 * - `derived`: computed from other rows.
 * - `version`: how often each computer changed the row (`version-vector.ts`).
 */
type FieldKind =
  | "id"
  | "project"
  | "parent"
  | "ref"
  | "choice"
  | "names"
  | "content"
  | "state"
  | "place"
  | "time"
  | "local"
  | "mark"
  | "derived"
  | "version";
type Field = FieldKind | { kind: FieldKind; target: ProjectDataCarriedTable };
type FieldTable = {
  [Table in ProjectDataCarriedTable]: Record<(typeof PROJECT_DATA_EXPORT_COLUMNS)[Table][number], Field>;
};

/**
 * The one list of what each exported column is. A column added to an exported table does not compile until it is
 * classified here; the tests hold the targets to the schema's foreign keys.
 *
 * This is about one row on two computers. `SESSION_COLUMN_CLASSES` answers another question (which writes the
 * readers of `sessions.content_seq` must see) and is frozen with its migration, so the two are not one list.
 */
export const PROJECT_DATA_FIELDS = {
  projects: {
    id: "id",
    name: "local",
    root_path: "local",
    status: "local",
    last_ingested_at: "local",
    repository_url: "local",
    created_at: "time",
    updated_at: "time",
  },
  sessions: {
    id: "id",
    project_id: "project",
    external_session_id: "names",
    idempotency_key: "content",
    title: "content",
    summary: "content",
    work_summary_json: "content",
    status: "content",
    execution_status: "content",
    completed_at: "content",
    commit_sha: "content",
    git_branch: "content",
    changed_files_json: "content",
    changed_files_provenance_json: "content",
    changed_file_changes_json: "content",
    changed_files_confirmed: "content",
    verification_json: "content",
    void_reason: "content",
    started_at: "content",
    agent_client: "content",
    agent_model: "content",
    voided_at: "state",
    created_at: "time",
    updated_at: "time",
    content_updated_at: "time",
    redaction_count: "derived",
    vv: "version",
  },
  work_events: {
    id: "id",
    session_id: { kind: "parent", target: "sessions" },
    type: "content",
    summary: "content",
    details_json: "content",
    occurred_at: "time",
  },
  raw_snapshots: {
    id: "id",
    session_id: { kind: "parent", target: "sessions" },
    project_id: "project",
    kind: "content",
    content: "content",
    source_path: "local",
    captured_at: "time",
  },
  evidence: {
    id: "id",
    session_id: { kind: "parent", target: "sessions" },
    project_id: "project",
    kind: "content",
    reference: "content",
    summary: "content",
    void_reason: "content",
    voided_at: "state",
    captured_at: "time",
    state_changed_at: "time",
    vv: "version",
  },
  void_audit: {
    id: "id",
    session_id: { kind: "parent", target: "sessions" },
    project_id: "project",
    target_id: "names",
    target_type: "content",
    action: "content",
    reason: "content",
    occurred_at: "time",
  },
  session_verification_updates: {
    id: "id",
    session_id: { kind: "parent", target: "sessions" },
    source: "content",
    previous_json: "content",
    resulting_json: "content",
    created_at: "time",
  },
  session_links: {
    id: "id",
    session_id: { kind: "parent", target: "sessions" },
    related_session_id: { kind: "parent", target: "sessions" },
    relation: "content",
    source: "content",
    removed_at: "state",
    created_at: "time",
    // A decision makes an automatic link a decided one, and changes nothing else where it says the same.
    changed_at: "state",
    vv: "version",
  },
  knowledge: {
    id: "id",
    project_id: "project",
    session_id: { kind: "ref", target: "sessions" },
    supersedes_id: { kind: "ref", target: "knowledge" },
    idempotency_key: "content",
    kind: "content",
    title: "content",
    body: "content",
    tags_json: "content",
    references_json: "content",
    status: "content",
    applies_to_json: "content",
    last_confirmed_at: "derived",
    last_confirmed_session_id: { kind: "derived", target: "sessions" },
    review_json: "derived",
    convention_confirmed_at: "mark",
    convention_withdrawal_json: "mark",
    created_at: "time",
    updated_at: "time",
    vv: "version",
  },
  session_decisions: {
    id: "id",
    session_id: { kind: "parent", target: "sessions" },
    project_id: "project",
    knowledge_id: { kind: "choice", target: "knowledge" },
    review_request_id: { kind: "ref", target: "agent_review_requests" },
    origin: "content",
    left_json: "content",
    review_status: "content",
    reviewed_by: "content",
    review_reason: "content",
    reviewed_at: "state",
    position: "place",
    text: "place",
    retired_at: "place",
    vv: "version",
  },
  knowledge_pages: {
    id: "id",
    project_id: "project",
    title: "content",
    question: "content",
    sections_json: "derived",
    version: "derived",
    sourced_through: "derived",
    last_author: "derived",
    checked_through_session_id: { kind: "ref", target: "sessions" },
    covered_through_session_id: "names",
    covered_through_completed_at: "local",
    slug: "local",
    created_at: "time",
    updated_at: "time",
    vv: "version",
  },
  knowledge_page_versions: {
    id: "id",
    page_id: { kind: "parent", target: "knowledge_pages" },
    project_id: "project",
    read_from_session_id: "names",
    title: "content",
    question: "content",
    sections_json: "content",
    author: "content",
    idempotency_key: "content",
    version: "local",
    created_at: "time",
    read_from_completed_at: "time",
  },
  knowledge_page_update_requests: {
    id: "id",
    page_id: { kind: "parent", target: "knowledge_pages" },
    project_id: "project",
    requested_at: "time",
    answered_by: "state",
  },
  session_diagrams: {
    id: "id",
    session_id: { kind: "parent", target: "sessions" },
    project_id: "project",
    idempotency_key: "content",
    title: "content",
    kind: "content",
    format_version: "content",
    source: "content",
    void_reason: "content",
    voided_at: "state",
    created_at: "time",
    state_changed_at: "time",
    vv: "version",
  },
  knowledge_audit: {
    id: "id",
    knowledge_id: { kind: "parent", target: "knowledge" },
    project_id: "project",
    action: "content",
    before_json: "content",
    after_json: "content",
    changed_fields_json: "content",
    sequence: "local",
    occurred_at: "time",
  },
  knowledge_feedback: {
    id: "id",
    knowledge_id: { kind: "parent", target: "knowledge" },
    session_id: { kind: "parent", target: "sessions" },
    project_id: "project",
    kind: "content",
    seen_json: "content",
    reversed_at: "state",
    occurred_at: "time",
  },
  knowledge_candidate_requests: {
    id: "id",
    project_id: "project",
    status: "content",
    failure_reason: "content",
    source_session_ids_json: "content",
    candidate_count: "derived",
    requested_at: "time",
    started_at: "time",
    completed_at: "time",
  },
  knowledge_candidates: {
    id: "id",
    request_id: { kind: "parent", target: "knowledge_candidate_requests" },
    project_id: "project",
    session_id: { kind: "ref", target: "sessions" },
    knowledge_id: { kind: "choice", target: "knowledge" },
    review_request_id: { kind: "ref", target: "agent_review_requests" },
    kind: "content",
    title: "content",
    body: "content",
    tags_json: "content",
    references_json: "content",
    applies_to_json: "content",
    rationale: "content",
    status: "content",
    reviewed_by: "content",
    review_reason: "content",
    overlaps_json: "local",
    created_at: "time",
    decided_at: "time",
    vv: "version",
  },
  session_summary_updates: {
    id: "id",
    session_id: { kind: "parent", target: "sessions" },
    idempotency_key: "content",
    mode: "content",
    summary: "content",
    previous_summary: "content",
    resulting_summary: "content",
    created_at: "time",
  },
  session_work_summary_updates: {
    id: "id",
    session_id: { kind: "parent", target: "sessions" },
    idempotency_key: "content",
    mode: "content",
    work_summary_json: "content",
    previous_work_summary_json: "content",
    resulting_work_summary_json: "content",
    created_at: "time",
  },
  outstanding_items: {
    id: "id",
    source_session_id: { kind: "parent", target: "sessions" },
    project_id: "project",
    status: "content",
    position: "place",
    text: "place",
    retired_at: "place",
    created_at: "time",
    updated_at: "time",
    vv: "version",
  },
  outstanding_item_events: {
    id: "id",
    item_id: { kind: "parent", target: "outstanding_items" },
    cleanup_request_id: { kind: "parent", target: "outstanding_cleanup_requests" },
    cleanup_proposal_id: { kind: "parent", target: "outstanding_cleanup_proposals" },
    project_id: "project",
    actor_session_id: { kind: "names", target: "sessions" },
    from_status: "content",
    to_status: "content",
    source: "content",
    created_at: "time",
  },
  outstanding_cleanup_requests: {
    id: "id",
    project_id: "project",
    idempotency_key: "content",
    status: "content",
    item_count: "derived",
    requested_at: "time",
    completed_at: "time",
  },
  outstanding_cleanup_submissions: {
    id: "id",
    request_id: { kind: "parent", target: "outstanding_cleanup_requests" },
    project_id: "project",
    idempotency_key: "content",
    payload_hash: "content",
    created_at: "time",
  },
  outstanding_cleanup_request_items: {
    id: "id",
    request_id: { kind: "parent", target: "outstanding_cleanup_requests" },
    item_id: { kind: "parent", target: "outstanding_items" },
    source_session_id: { kind: "parent", target: "sessions" },
    examined_submission_id: { kind: "parent", target: "outstanding_cleanup_submissions" },
    project_id: "project",
    position: "content",
    text: "content",
    source_fingerprint: "content",
    item_updated_at: "time",
    source_updated_at: "time",
    source_completed_at: "time",
  },
  outstanding_cleanup_proposals: {
    id: "id",
    request_id: { kind: "parent", target: "outstanding_cleanup_requests" },
    request_item_id: { kind: "parent", target: "outstanding_cleanup_request_items" },
    submission_id: { kind: "parent", target: "outstanding_cleanup_submissions" },
    project_id: "project",
    target_status: "content",
    reason: "content",
    review_status: "content",
    kind: "content",
    evidence_count: "derived",
    created_at: "time",
    decided_at: "time",
  },
  outstanding_cleanup_proposal_evidence: {
    id: "id",
    proposal_id: { kind: "parent", target: "outstanding_cleanup_proposals" },
    session_id: { kind: "parent", target: "sessions" },
    project_id: "project",
    session_fingerprint: "content",
    session_updated_at: "time",
    session_completed_at: "time",
  },
  agent_review_requests: {
    id: "id",
    project_id: "project",
    idempotency_key: "content",
    status: "content",
    failure_reason: "content",
    completion_pages_json: "content",
    item_count: "derived",
    omitted_count: "derived",
    requested_at: "time",
    started_at: "time",
    completed_at: "time",
  },
  agent_review_submissions: {
    id: "id",
    request_id: { kind: "parent", target: "agent_review_requests" },
    project_id: "project",
    idempotency_key: "content",
    payload_hash: "content",
    results_json: "content",
    created_at: "time",
  },
  agent_review_request_items: {
    id: "id",
    request_id: { kind: "parent", target: "agent_review_requests" },
    project_id: "project",
    item_id: "names",
    source_session_id: { kind: "names", target: "sessions" },
    submission_id: "names",
    knowledge_id: { kind: "names", target: "knowledge" },
    item_kind: "content",
    position: "content",
    fingerprint: "content",
    verdict: "content",
    outcome: "content",
    reason: "content",
    decision_sequence: "content",
    decided_at: "time",
    overturned_at: "time",
  },
} as const satisfies FieldTable;

export interface FieldTarget {
  table: ProjectDataCarriedTable;
  column: string;
  kind: FieldKind;
  target: ProjectDataCarriedTable;
}

/** Whether the permanent deletion of the target empties the column, and the row stays. */
export const emptiesWithTarget = (kind: FieldKind): kind is "ref" | "choice" => kind === "ref" || kind === "choice";

/** Every column that holds the id of a row of a known table, in table and column order. */
export const FIELD_TARGETS: readonly FieldTarget[] = Object.entries(PROJECT_DATA_FIELDS).flatMap(([table, fields]) =>
  Object.entries(fields as Record<string, Field>).flatMap(([column, field]) =>
    typeof field === "string" ? [] : [{ table: table as ProjectDataCarriedTable, column, ...field }],
  ),
);
