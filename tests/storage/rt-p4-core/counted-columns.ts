import type { VersionedTable } from "../../../packages/core/src/index.js";

/**
 * Whether a change of a column is a change of what the row says to another computer. Written by hand and read from
 * nothing of the product, so that a column classified wrongly there does not agree with itself here.
 *
 * - `counts`: another value is another content.
 * - `presence`: only whether there is a value; which one is no content.
 * - `choice`: another target counts, an emptied one does not.
 * - `not`: no value of it is somebody's edit of this row.
 */
export type Verdict = "counts" | "presence" | "choice" | "not";
type Judged = readonly [Verdict, string];

const ID: Judged = ["not", "names the row and never changes"];
const PROJECT: Judged = ["not", "an import may map it to the project here"];
const OWNER: Judged = ["counts", "a row under another owner says something else"];
const WHEN: Judged = ["not", "when a write happened, not what it said"];
const LISTED: Judged = ["not", "the list of the owning Session says it, and counts there"];
const ORDER: Judged = ["not", "an order of writes of this database"];
const VECTOR: Judged = ["not", "the count itself"];
const SHOWN: Judged = ["counts", "a reader sees it"];
const VOIDED: Judged = ["presence", "void or not; the moment is no content"];
const KEY: Judged = ["counts", "which work the row stands for"];
const SOURCE: Judged = ["not", "set once; only the deletion of its target empties it"];
const REQUEST: Judged = ["not", "the request that answered; the answer beside it counts"];
const HERE: Judged = ["not", "this computer's own, never taken from a file"];
const DERIVED: Judged = ["not", "computed from other rows, which travel themselves"];

export const COUNTED_COLUMNS: Readonly<Record<VersionedTable, Readonly<Record<string, Judged>>>> = {
  sessions: {
    id: ID,
    project_id: PROJECT,
    external_session_id: ["not", "the name of the client's own conversation"],
    idempotency_key: KEY,
    title: SHOWN,
    summary: SHOWN,
    work_summary_json: SHOWN,
    status: SHOWN,
    execution_status: SHOWN,
    completed_at: ["counts", "when the work ended, as the author gives it"],
    created_at: WHEN,
    commit_sha: SHOWN,
    git_branch: SHOWN,
    changed_files_json: SHOWN,
    changed_files_provenance_json: SHOWN,
    changed_file_changes_json: SHOWN,
    verification_json: SHOWN,
    voided_at: VOIDED,
    void_reason: SHOWN,
    started_at: ["counts", "when the work began, as the author gives it"],
    updated_at: WHEN,
    changed_files_confirmed: SHOWN,
    redaction_count: ["not", "how much was masked; the masked text counts"],
    agent_client: SHOWN,
    agent_model: SHOWN,
    content_updated_at: WHEN,
    receipt_revision: ORDER,
    walk_seq: ORDER,
    change_seq: ORDER,
    checkout: HERE,
    request_fingerprint: HERE,
    content_seq: ORDER,
    first_idempotency_key: HERE,
    vv: VECTOR,
  },
  evidence: {
    id: ID,
    session_id: OWNER,
    project_id: PROJECT,
    kind: SHOWN,
    reference: SHOWN,
    summary: SHOWN,
    captured_at: WHEN,
    voided_at: VOIDED,
    void_reason: SHOWN,
    state_changed_at: WHEN,
    walk_seq: ORDER,
    vv: VECTOR,
  },
  session_links: {
    id: ID,
    session_id: OWNER,
    related_session_id: OWNER,
    relation: SHOWN,
    source: ["counts", "who linked them: a decided link wins over an automatic one"],
    created_at: WHEN,
    removed_at: ["presence", "linked or not"],
    changed_at: ["presence", "decided by somebody or not"],
    walk_seq: ORDER,
    vv: VECTOR,
  },
  knowledge: {
    id: ID,
    project_id: PROJECT,
    session_id: SOURCE,
    idempotency_key: KEY,
    kind: SHOWN,
    title: SHOWN,
    body: SHOWN,
    tags_json: SHOWN,
    references_json: SHOWN,
    status: ["counts", "archived or not by somebody; the archive a newer version shows is no edit"],
    created_at: WHEN,
    updated_at: WHEN,
    applies_to_json: SHOWN,
    last_confirmed_at: DERIVED,
    last_confirmed_session_id: DERIVED,
    supersedes_id: SOURCE,
    review_json: DERIVED,
    convention_confirmed_at: HERE,
    convention_withdrawal_json: HERE,
    change_seq: ORDER,
    walk_seq: ORDER,
    status_overridden: ["not", "whether the shown archive comes from a newer version"],
    vv: VECTOR,
  },
  session_decisions: {
    id: ID,
    session_id: OWNER,
    project_id: PROJECT,
    position: LISTED,
    text: LISTED,
    origin: SHOWN,
    review_status: SHOWN,
    reviewed_at: ["presence", "reviewed or not"],
    knowledge_id: ["choice", "which Knowledge somebody made of it"],
    reviewed_by: SHOWN,
    review_reason: SHOWN,
    review_request_id: REQUEST,
    retired_at: LISTED,
    vv: VECTOR,
  },
  knowledge_pages: {
    id: ID,
    project_id: PROJECT,
    slug: ["not", "the page's address, given once"],
    title: SHOWN,
    question: SHOWN,
    sections_json: ["not", "the text of the current page version, which travels itself"],
    version: DERIVED,
    sourced_through: DERIVED,
    update_requested_at: WHEN,
    last_author: DERIVED,
    created_at: WHEN,
    updated_at: WHEN,
    checked_through_session_id: ["not", "how far somebody read, which only grows and is joined"],
    covered_through_completed_at: HERE,
    covered_through_session_id: ["not", "how far the page read, which only grows and is joined"],
    reviewed_through_revision: HERE,
    review_basis_json: HERE,
    source_marks_json: HERE,
    walk_seq: ORDER,
    vv: VECTOR,
  },
  session_diagrams: {
    id: ID,
    session_id: OWNER,
    project_id: PROJECT,
    idempotency_key: KEY,
    title: SHOWN,
    kind: SHOWN,
    format_version: SHOWN,
    source: SHOWN,
    created_at: WHEN,
    voided_at: VOIDED,
    void_reason: SHOWN,
    state_changed_at: WHEN,
    vv: VECTOR,
  },
  knowledge_candidates: {
    id: ID,
    request_id: OWNER,
    project_id: PROJECT,
    session_id: SOURCE,
    kind: SHOWN,
    title: SHOWN,
    body: SHOWN,
    tags_json: SHOWN,
    references_json: SHOWN,
    applies_to_json: SHOWN,
    rationale: SHOWN,
    status: SHOWN,
    knowledge_id: ["choice", "which Knowledge somebody made of it"],
    created_at: WHEN,
    decided_at: WHEN,
    overlaps_json: HERE,
    reviewed_by: SHOWN,
    review_reason: SHOWN,
    review_request_id: REQUEST,
    walk_seq: ORDER,
    vv: VECTOR,
  },
  outstanding_items: {
    id: ID,
    source_session_id: OWNER,
    project_id: PROJECT,
    position: LISTED,
    text: LISTED,
    status: SHOWN,
    created_at: WHEN,
    updated_at: WHEN,
    walk_seq: ORDER,
    retired_at: LISTED,
    vv: VECTOR,
  },
};

/** What the database keeps itself: a write by hand is answered by a trigger or refused. */
export const KEPT_BY_DATABASE: ReadonlySet<string> = new Set([
  "id",
  "vv",
  "walk_seq",
  "change_seq",
  "content_seq",
  "status_overridden",
]);
