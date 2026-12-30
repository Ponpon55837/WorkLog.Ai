import type { ProjectDataCarriedTable, ProjectDataTable } from "@work-intelligence/core";
import { IMPORT_REASON_ZH } from "./import-reason-text.js";
import { emptiesWithTarget, FIELD_TARGETS } from "./project-data-fields.js";

/** What a row and its parent must say alike; `reason` is what an import answers when they do not. */
interface ParentAgreement {
  /** A column of the parent, or of the parent's own parent when `through` names the reference to follow. */
  parent: string;
  through?: string;
  /** The column of the row that holds the same value; without one the parent's value is one of `values`. */
  own?: string;
  /** Without values, any value but NULL. */
  values?: readonly string[];
  reason: string;
}

interface ReferenceRule {
  table: ProjectDataCarriedTable;
  column: string;
  /** The rows the reference is of, and what the column names in them; every row, by the field table, when absent. */
  when?: { column: string; value: string; parent: ProjectDataCarriedTable };
  /** The table has no project of its own: the parent says which project the row belongs to. */
  owner?: true;
  /** A row may outlive its parent, or cite one the file does not carry. Always so for a `ref` of the field table. */
  optional?: boolean;
  /** No index of every row starts with the column, so an export cannot ask which rows cite a parent. */
  unindexed?: true;
  /** What an import answers when the parent is not here. An optional parent without a text is never asked for. */
  unavailable?: string;
  /** A parent stored here serves the row even where the file's copy of the parent conflicts. */
  storedServes?: true;
  /** What an import answers when the parent is not in the file, even if it is here. */
  travels?: string;
  agree: readonly ParentAgreement[];
}

export interface ProjectDataReference extends ReferenceRule {
  parent: ProjectDataCarriedTable;
}

const same = (column: string, reason: string): ParentAgreement => ({ own: column, parent: column, reason });
const sameProject = (reason: string = IMPORT_REASON_ZH.otherProject): ParentAgreement => same("project_id", reason);

const REFERENCE_RULES: readonly ReferenceRule[] = [
  ...(
    ["work_events", "session_verification_updates", "session_summary_updates", "session_work_summary_updates"] as const
  ).map((table): ReferenceRule => ({
    table,
    column: "session_id",
    owner: true,
    unavailable: IMPORT_REASON_ZH.sessionUnavailable,
    agree: [],
  })),
  // A link is of both its Sessions, so either may be here and not in the file.
  ...(["session_id", "related_session_id"] as const).map((column): ReferenceRule => ({
    table: "session_links",
    column,
    unavailable: IMPORT_REASON_ZH.linkedSessionUnavailable,
    agree: [],
  })),
  ...(
    [
      "raw_snapshots",
      "evidence",
      "void_audit",
      "knowledge",
      "session_decisions",
      "session_diagrams",
      "knowledge_feedback",
      "knowledge_candidates",
    ] as const
  ).map((table): ReferenceRule => ({
    table,
    column: "session_id",
    unavailable: IMPORT_REASON_ZH.sessionUnavailable,
    agree: [sameProject()],
  })),
  {
    table: "void_audit",
    column: "target_id",
    when: { column: "target_type", value: "session", parent: "sessions" },
    unindexed: true,
    unavailable: IMPORT_REASON_ZH.voidTargetUnavailable,
    agree: [sameProject(), { own: "session_id", parent: "id", reason: IMPORT_REASON_ZH.voidSessionMismatch }],
  },
  {
    table: "void_audit",
    column: "target_id",
    when: { column: "target_type", value: "evidence", parent: "evidence" },
    unindexed: true,
    unavailable: IMPORT_REASON_ZH.voidTargetUnavailable,
    agree: [sameProject(), same("session_id", IMPORT_REASON_ZH.voidSessionMismatch)],
  },
  {
    table: "knowledge",
    column: "last_confirmed_session_id",
    unindexed: true,
    unavailable: IMPORT_REASON_ZH.confirmingSessionUnavailable,
    agree: [sameProject()],
  },
  {
    table: "knowledge",
    column: "supersedes_id",
    unavailable: IMPORT_REASON_ZH.supersededUnavailable,
    agree: [sameProject()],
  },
  {
    table: "session_decisions",
    column: "knowledge_id",
    unavailable: IMPORT_REASON_ZH.decisionKnowledgeUnavailable,
    agree: [sameProject()],
  },
  ...(["session_decisions", "knowledge_candidates"] as const).map((table): ReferenceRule => ({
    table,
    column: "review_request_id",
    agree: [sameProject()],
  })),
  {
    table: "knowledge_audit",
    column: "knowledge_id",
    unavailable: IMPORT_REASON_ZH.knowledgeUnavailable,
    agree: [sameProject()],
  },
  {
    table: "knowledge_feedback",
    column: "knowledge_id",
    travels: IMPORT_REASON_ZH.feedbackNotImported,
    unavailable: IMPORT_REASON_ZH.feedbackUnavailable,
    agree: [sameProject()],
  },
  {
    table: "knowledge_candidates",
    column: "knowledge_id",
    unavailable: IMPORT_REASON_ZH.knowledgeUnavailable,
    agree: [sameProject()],
  },
  {
    table: "knowledge_candidates",
    column: "request_id",
    unavailable: IMPORT_REASON_ZH.requestUnavailable,
    agree: [sameProject()],
  },
  {
    table: "knowledge_pages",
    column: "checked_through_session_id",
    unavailable: IMPORT_REASON_ZH.pageCursor,
    agree: [sameProject(IMPORT_REASON_ZH.pageCursor)],
  },
  {
    table: "knowledge_page_versions",
    column: "page_id",
    travels: IMPORT_REASON_ZH.pageVersionNotImported,
    unavailable: IMPORT_REASON_ZH.pageVersionUnavailable,
    agree: [sameProject()],
  },
  // Which requests are answered does not depend on which body of the page wins.
  {
    table: "knowledge_page_update_requests",
    column: "page_id",
    storedServes: true,
    travels: IMPORT_REASON_ZH.pageRequestNotImported,
    unavailable: IMPORT_REASON_ZH.pageRequestUnavailable,
    agree: [sameProject()],
  },
  {
    table: "outstanding_items",
    column: "source_session_id",
    unavailable: IMPORT_REASON_ZH.itemSession,
    agree: [sameProject(IMPORT_REASON_ZH.itemSession)],
  },
  {
    table: "outstanding_item_events",
    column: "item_id",
    unavailable: IMPORT_REASON_ZH.itemEventUnavailable,
    agree: [sameProject(IMPORT_REASON_ZH.itemEventProject)],
  },
  // A Session's permanent deletion leaves its id on what it did to the items of others.
  {
    table: "outstanding_item_events",
    column: "actor_session_id",
    optional: true,
    unindexed: true,
    unavailable: IMPORT_REASON_ZH.itemEventActor,
    agree: [sameProject(IMPORT_REASON_ZH.itemEventActor)],
  },
  {
    table: "outstanding_item_events",
    column: "cleanup_request_id",
    unavailable: IMPORT_REASON_ZH.cleanupEventUnavailable,
    agree: [sameProject(IMPORT_REASON_ZH.cleanupEventScope)],
  },
  {
    table: "outstanding_item_events",
    column: "cleanup_proposal_id",
    unavailable: IMPORT_REASON_ZH.cleanupEventUnavailable,
    agree: [
      sameProject(IMPORT_REASON_ZH.cleanupEventScope),
      { own: "cleanup_request_id", parent: "request_id", reason: IMPORT_REASON_ZH.cleanupEventScope },
      { own: "item_id", parent: "item_id", through: "request_item_id", reason: IMPORT_REASON_ZH.cleanupEventScope },
      { parent: "review_status", values: ["accepted"], reason: IMPORT_REASON_ZH.cleanupEventStatus },
      { own: "to_status", parent: "target_status", reason: IMPORT_REASON_ZH.cleanupEventStatus },
    ],
  },
  {
    table: "outstanding_cleanup_submissions",
    column: "request_id",
    unavailable: IMPORT_REASON_ZH.submissionRequestUnavailable,
    agree: [sameProject(IMPORT_REASON_ZH.submissionProject)],
  },
  {
    table: "outstanding_cleanup_request_items",
    column: "request_id",
    unavailable: IMPORT_REASON_ZH.cleanupItemRequestUnavailable,
    agree: [sameProject(IMPORT_REASON_ZH.cleanupItemProject)],
  },
  {
    table: "outstanding_cleanup_request_items",
    column: "item_id",
    unavailable: IMPORT_REASON_ZH.cleanupItemTarget,
    agree: [
      sameProject(IMPORT_REASON_ZH.cleanupItemTarget),
      same("source_session_id", IMPORT_REASON_ZH.cleanupItemSource),
    ],
  },
  {
    table: "outstanding_cleanup_request_items",
    column: "source_session_id",
    unavailable: IMPORT_REASON_ZH.cleanupItemSession,
    agree: [sameProject(IMPORT_REASON_ZH.cleanupItemSession)],
  },
  {
    table: "outstanding_cleanup_request_items",
    column: "examined_submission_id",
    unavailable: IMPORT_REASON_ZH.cleanupItemSubmissionUnavailable,
    agree: [
      sameProject(IMPORT_REASON_ZH.cleanupItemSubmission),
      same("request_id", IMPORT_REASON_ZH.cleanupItemSubmission),
    ],
  },
  {
    table: "outstanding_cleanup_proposals",
    column: "request_id",
    unavailable: IMPORT_REASON_ZH.proposalUnavailable,
    agree: [sameProject(IMPORT_REASON_ZH.proposalScope)],
  },
  {
    table: "outstanding_cleanup_proposals",
    column: "request_item_id",
    unavailable: IMPORT_REASON_ZH.proposalUnavailable,
    agree: [
      sameProject(IMPORT_REASON_ZH.proposalScope),
      same("request_id", IMPORT_REASON_ZH.proposalScope),
      { parent: "examined_submission_id", reason: IMPORT_REASON_ZH.proposalItemUnexamined },
    ],
  },
  {
    table: "outstanding_cleanup_proposals",
    column: "submission_id",
    unavailable: IMPORT_REASON_ZH.proposalUnavailable,
    agree: [sameProject(IMPORT_REASON_ZH.proposalScope), same("request_id", IMPORT_REASON_ZH.proposalScope)],
  },
  {
    table: "outstanding_cleanup_proposal_evidence",
    column: "proposal_id",
    unavailable: IMPORT_REASON_ZH.proposalEvidenceUnavailable,
    agree: [sameProject(IMPORT_REASON_ZH.proposalEvidenceSession)],
  },
  {
    table: "outstanding_cleanup_proposal_evidence",
    column: "session_id",
    unavailable: IMPORT_REASON_ZH.sessionUnavailable,
    agree: [sameProject(IMPORT_REASON_ZH.proposalEvidenceSession)],
  },
  {
    table: "agent_review_submissions",
    column: "request_id",
    unavailable: IMPORT_REASON_ZH.reviewRequestUnavailable,
    agree: [sameProject()],
  },
  // First of the table's references: a Session of another project would also be the wrong Session of the decision.
  {
    table: "agent_review_request_items",
    column: "item_id",
    when: { column: "item_kind", value: "decision", parent: "session_decisions" },
    optional: true,
    agree: [
      {
        own: "source_session_id",
        parent: "session_id",
        reason: IMPORT_REASON_ZH.reviewDecisionSession,
      },
    ],
  },
  {
    table: "agent_review_request_items",
    column: "request_id",
    unavailable: IMPORT_REASON_ZH.reviewRequestUnavailable,
    agree: [sameProject()],
  },
  {
    table: "agent_review_request_items",
    column: "knowledge_id",
    unavailable: IMPORT_REASON_ZH.reviewKnowledgeUnavailable,
    agree: [sameProject()],
  },
  // The permanent deletion of a candidate's Session leaves its id on the review of the candidate.
  {
    table: "agent_review_request_items",
    column: "source_session_id",
    optional: true,
    agree: [sameProject()],
  },
];

/** The rule with the parent its column names, which only the field table says. */
function withParent(rule: ReferenceRule): ProjectDataReference {
  if (rule.when) return { ...rule, parent: rule.when.parent };
  const field = FIELD_TARGETS.find(({ table, column }) => table === rule.table && column === rule.column);
  if (!field) throw new Error(`${rule.table}.${rule.column} has no target in the field table.`);
  return { ...rule, parent: field.target, optional: rule.optional ?? emptiesWithTarget(field.kind) };
}

/**
 * Every column that names a parent row, with what the two must say alike. An export proves its rows by this list before
 * it writes one (`project-data-completeness.ts`), and an import judges a file's rows by the same list.
 */
export const PROJECT_DATA_REFERENCES: readonly ProjectDataReference[] = REFERENCE_RULES.map(withParent);

const referencesByTable = new Map<ProjectDataTable, readonly ProjectDataReference[]>();
for (const { table } of PROJECT_DATA_REFERENCES) {
  if (!referencesByTable.has(table)) {
    referencesByTable.set(
      table,
      PROJECT_DATA_REFERENCES.filter((reference) => reference.table === table),
    );
  }
}

export function referencesOf(table: ProjectDataTable): readonly ProjectDataReference[] {
  return referencesByTable.get(table) ?? [];
}

/** The table a row of `table` names in `column`. */
export function parentTableOf(table: ProjectDataTable, column: string): ProjectDataCarriedTable {
  const reference = referencesOf(table).find((candidate) => candidate.column === column);
  if (!reference) throw new Error(`${table}.${column} names no parent.`);
  return reference.parent;
}
