import type { ProjectDataTable } from "@work-intelligence/core";
import { MIGRATION_94_CHANGES } from "./schema-migrations.js";

/**
 * What a write of one table changes: `type` is the queued entity and `id` the column of the table that holds its ID.
 * With `columns` the entry is an input group: queued, as `input`, only by an UPDATE that changes one of them. With
 * `when` it is an input group too, queued by every event whose old or new row meets that SQL condition. `of` names the
 * entity's own table when this is another one: the op then says whether its row is there, whatever was written last.
 */
export interface ChangeEntry {
  readonly type: string;
  readonly id: string;
  readonly columns?: readonly string[];
  readonly of?: string;
  readonly when?: (row: "NEW" | "OLD") => string;
}

type Missing = Exclude<ProjectDataTable, keyof typeof MIGRATION_94_CHANGES>;
type Unknown = Exclude<keyof typeof MIGRATION_94_CHANGES, ProjectDataTable>;

/**
 * The live change map: the constant of the last migration that wrote the queue triggers. A project-data table it does
 * not name, or a name that is no such table, does not type-check.
 * @internal test-only
 */
export const CHANGE_MAP: [Missing | Unknown] extends [never]
  ? Readonly<Record<ProjectDataTable, readonly ChangeEntry[]>>
  : never = MIGRATION_94_CHANGES;

/**
 * Why each table with no entry queues nothing: no projection reads it, or the write that matters to one also writes a
 * table that has an entry.
 * @internal test-only
 */
export const NO_CHANGES: Readonly<Partial<Record<ProjectDataTable, string>>> = {
  evidence: "no projection reads Evidence: files, references, links and search read none of it",
  knowledge_candidates: "no projection reads a candidate; an accepted one also writes the knowledge row",
  report_summaries: "no projection reads a report",
  outstanding_items: "no projection reads an outstanding item; its list is read from the rows",
  outstanding_item_events: "history of an outstanding item, which no projection reads",
  void_audit:
    "history of a void; the void itself is written on the Session row, and no projection reads an Evidence void",
  session_verification_updates: "history of a change that also writes the Session row",
  session_decisions: "part of its Session that no projection reads",
  session_diagrams: "no projection reads diagrams",
  knowledge_audit:
    "history of a change that also writes the knowledge row, or a decision about replacements that no projection reads",
  knowledge_candidate_requests: "a request's frozen inputs, not the grounds of a record",
  report_synthesis_requests: "a request's frozen inputs, not the grounds of a record",
  report_presentations: "how a report is shown; no projection reads it",
  attention_preferences: "the reader's own snooze and dismiss choices",
  metadata_backfill_requests: "a request's frozen inputs, not the grounds of a record",
  session_summary_updates: "history of a change that also writes the Session row",
  session_work_summary_updates: "history of a change that also writes the Session row",
  outstanding_cleanup_requests: "a request's state; no projection reads it",
  outstanding_cleanup_submissions: "the receipt of a submission; no projection reads it",
  outstanding_cleanup_request_items: "a request's frozen copy of its items",
  outstanding_cleanup_proposals: "a proposal's review state; no projection reads it",
  outstanding_cleanup_proposal_evidence: "the grounds of a proposal; no projection reads them",
  agent_review_requests: "a request's state; no projection reads it",
  agent_review_submissions: "the receipt of a submission; no projection reads it",
  agent_review_request_items:
    "a request's frozen inputs and verdicts; an applied verdict writes the record's own table",
  report_summary_replacements: "the version chain of reports, joined when it is read",
};
