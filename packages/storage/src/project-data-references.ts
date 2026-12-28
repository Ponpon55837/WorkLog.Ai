import type { ProjectDataTable } from "@work-intelligence/core";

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

export interface ProjectDataReference {
  table: ProjectDataTable;
  column: string;
  parent: ProjectDataTable;
  /** The rows the reference is of; every row when absent. */
  when?: { column: string; value: string };
  /** The table has no project of its own: the parent says which project the row belongs to. */
  owner?: true;
  /** A row may outlive its parent, or cite one the file does not carry. */
  optional?: true;
  /** What an import answers when the parent is not here. An optional parent without a text is never asked for. */
  unavailable?: string;
  /** What an import answers when the parent is not in the file, even if it is here. */
  travels?: string;
  agree: readonly ParentAgreement[];
}

const OTHER_PROJECT_REASON = "上層資料屬於另一個專案。";
const SESSION_UNAVAILABLE = "關聯的 Session 發生衝突或不存在。";
export const UNAVAILABLE_KNOWLEDGE_REASON = "關聯的 Knowledge 發生衝突或不存在。";
const REQUEST_UNAVAILABLE = "關聯的請求發生衝突或不存在。";
const VOID_TARGET_UNAVAILABLE = "作廢紀錄的目標發生衝突或不存在。";
const VOID_SESSION_MISMATCH = "作廢紀錄的 Session 與它的目標所屬的 Session 不一致。";
const REVIEW_REQUEST_UNAVAILABLE = "Agent 審查資料對應的請求發生衝突或不存在。";
const ITEM_SESSION = "待結項必須關聯同一專案中可用的來源 Session。";
const ACTOR_SESSION = "待結項稽核事件的 actor Session 必須位於同一專案。";
const CLEANUP_EVENT_UNAVAILABLE = "清理稽核事件引用的請求或提案發生衝突或不存在。";
const CLEANUP_EVENT_SCOPE = "清理稽核事件的請求、提案、項目必須屬於同一專案與請求。";
const CLEANUP_EVENT_STATUS = "清理稽核事件必須對應已接受且狀態一致的提案。";
const CLEANUP_ITEM_TARGET = "清理快照項目必須引用同一專案中可用的待結項。";
const CLEANUP_ITEM_SESSION = "清理快照項目的來源 Session 必須位於同一專案。";
const CLEANUP_ITEM_SUBMISSION = "清理快照項目的提交紀錄必須屬於同一專案與請求。";
const PROPOSAL_UNAVAILABLE = "清理提案關聯的請求、快照項目或提交紀錄發生衝突或不存在。";
const PROPOSAL_SCOPE = "清理提案及其關聯資料必須屬於同一專案與請求。";
const PROPOSAL_EVIDENCE_SESSION = "清理提案證據 Session 必須位於提案所屬專案。";
const PAGE_CURSOR = "知識頁的已檢查游標必須指向同一專案中可用的 Session。";

const same = (column: string, reason: string): ParentAgreement => ({ own: column, parent: column, reason });
const sameProject = (reason = OTHER_PROJECT_REASON): ParentAgreement => same("project_id", reason);

/**
 * Every column that names a parent row, with what the two must say alike. An export proves its rows by this list before
 * it writes one (`project-data-completeness.ts`), and an import judges a file's rows by the same list.
 */
export const PROJECT_DATA_REFERENCES: readonly ProjectDataReference[] = [
  ...(
    [
      "work_events",
      "session_verification_updates",
      "session_links",
      "session_summary_updates",
      "session_work_summary_updates",
    ] as const
  ).map((table): ProjectDataReference => ({
    table,
    column: "session_id",
    parent: "sessions",
    owner: true,
    unavailable: SESSION_UNAVAILABLE,
    agree: [],
  })),
  {
    table: "session_links",
    column: "related_session_id",
    parent: "sessions",
    travels: "Session 關聯的兩端都必須包含在匯入範圍內。",
    unavailable: "關聯的另一端 Session 發生衝突或不存在。",
    agree: [],
  },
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
  ).map((table): ProjectDataReference => ({
    table,
    column: "session_id",
    parent: "sessions",
    unavailable: SESSION_UNAVAILABLE,
    agree: [sameProject()],
  })),
  {
    table: "void_audit",
    column: "target_id",
    parent: "sessions",
    when: { column: "target_type", value: "session" },
    unavailable: VOID_TARGET_UNAVAILABLE,
    agree: [sameProject(), { own: "session_id", parent: "id", reason: VOID_SESSION_MISMATCH }],
  },
  {
    table: "void_audit",
    column: "target_id",
    parent: "evidence",
    when: { column: "target_type", value: "evidence" },
    unavailable: VOID_TARGET_UNAVAILABLE,
    agree: [sameProject(), same("session_id", VOID_SESSION_MISMATCH)],
  },
  {
    table: "knowledge",
    column: "last_confirmed_session_id",
    parent: "sessions",
    unavailable: "Knowledge 的最後確認 Session 發生衝突或不存在。",
    agree: [sameProject()],
  },
  {
    table: "knowledge",
    column: "supersedes_id",
    parent: "knowledge",
    travels: "Knowledge 的 supersedes 關聯不在匯入範圍內。",
    unavailable: "Knowledge 的 supersedes 目標發生衝突或不存在。",
    agree: [sameProject()],
  },
  {
    table: "session_decisions",
    column: "knowledge_id",
    parent: "knowledge",
    unavailable: "決策引用的 Knowledge 發生衝突或不存在。",
    agree: [sameProject()],
  },
  // An import drops the citation of a request it does not have.
  ...(["session_decisions", "knowledge_candidates"] as const).map((table): ProjectDataReference => ({
    table,
    column: "review_request_id",
    parent: "agent_review_requests",
    optional: true,
    agree: [sameProject()],
  })),
  {
    table: "knowledge_audit",
    column: "knowledge_id",
    parent: "knowledge",
    unavailable: UNAVAILABLE_KNOWLEDGE_REASON,
    agree: [sameProject()],
  },
  {
    table: "knowledge_feedback",
    column: "knowledge_id",
    parent: "knowledge",
    travels: "Knowledge 回饋對應的 Knowledge 不在匯入範圍內。",
    unavailable: "Knowledge 回饋對應的 Knowledge 發生衝突或不存在。",
    agree: [sameProject()],
  },
  {
    table: "knowledge_candidates",
    column: "knowledge_id",
    parent: "knowledge",
    unavailable: UNAVAILABLE_KNOWLEDGE_REASON,
    agree: [sameProject()],
  },
  {
    table: "knowledge_candidates",
    column: "request_id",
    parent: "knowledge_candidate_requests",
    unavailable: REQUEST_UNAVAILABLE,
    agree: [sameProject()],
  },
  {
    table: "knowledge_pages",
    column: "checked_through_session_id",
    parent: "sessions",
    unavailable: PAGE_CURSOR,
    agree: [sameProject(PAGE_CURSOR)],
  },
  {
    table: "knowledge_page_versions",
    column: "page_id",
    parent: "knowledge_pages",
    travels: "知識頁版本對應的頁面不在匯入範圍內。",
    unavailable: "知識頁版本對應的頁面發生衝突或不存在。",
    agree: [sameProject()],
  },
  {
    table: "outstanding_items",
    column: "source_session_id",
    parent: "sessions",
    unavailable: ITEM_SESSION,
    agree: [sameProject(ITEM_SESSION)],
  },
  {
    table: "outstanding_item_events",
    column: "item_id",
    parent: "outstanding_items",
    unavailable: "待結項稽核事件對應的項目發生衝突或不存在。",
    agree: [sameProject("待結項稽核事件必須屬於對應項目的專案。")],
  },
  // A Session's permanent deletion leaves its id on what it did to the items of others.
  {
    table: "outstanding_item_events",
    column: "actor_session_id",
    parent: "sessions",
    optional: true,
    unavailable: ACTOR_SESSION,
    agree: [sameProject(ACTOR_SESSION)],
  },
  {
    table: "outstanding_item_events",
    column: "cleanup_request_id",
    parent: "outstanding_cleanup_requests",
    unavailable: CLEANUP_EVENT_UNAVAILABLE,
    agree: [sameProject(CLEANUP_EVENT_SCOPE)],
  },
  {
    table: "outstanding_item_events",
    column: "cleanup_proposal_id",
    parent: "outstanding_cleanup_proposals",
    unavailable: CLEANUP_EVENT_UNAVAILABLE,
    agree: [
      sameProject(CLEANUP_EVENT_SCOPE),
      { own: "cleanup_request_id", parent: "request_id", reason: CLEANUP_EVENT_SCOPE },
      { own: "item_id", parent: "item_id", through: "request_item_id", reason: CLEANUP_EVENT_SCOPE },
      { parent: "review_status", values: ["accepted"], reason: CLEANUP_EVENT_STATUS },
      { own: "to_status", parent: "target_status", reason: CLEANUP_EVENT_STATUS },
    ],
  },
  {
    table: "outstanding_cleanup_submissions",
    column: "request_id",
    parent: "outstanding_cleanup_requests",
    unavailable: "清理提案提交對應的請求發生衝突或不存在。",
    agree: [sameProject("清理提案提交與請求必須屬於同一專案。")],
  },
  {
    table: "outstanding_cleanup_request_items",
    column: "request_id",
    parent: "outstanding_cleanup_requests",
    unavailable: "清理快照項目對應的請求發生衝突或不存在。",
    agree: [sameProject("清理快照項目與請求必須屬於同一專案。")],
  },
  {
    table: "outstanding_cleanup_request_items",
    column: "item_id",
    parent: "outstanding_items",
    unavailable: CLEANUP_ITEM_TARGET,
    agree: [
      sameProject(CLEANUP_ITEM_TARGET),
      same("source_session_id", "清理快照項目的來源 Session 必須與待結項來源一致。"),
    ],
  },
  {
    table: "outstanding_cleanup_request_items",
    column: "source_session_id",
    parent: "sessions",
    unavailable: CLEANUP_ITEM_SESSION,
    agree: [sameProject(CLEANUP_ITEM_SESSION)],
  },
  {
    table: "outstanding_cleanup_request_items",
    column: "examined_submission_id",
    parent: "outstanding_cleanup_submissions",
    unavailable: "清理快照項目的提交紀錄發生衝突或不存在。",
    agree: [sameProject(CLEANUP_ITEM_SUBMISSION), same("request_id", CLEANUP_ITEM_SUBMISSION)],
  },
  {
    table: "outstanding_cleanup_proposals",
    column: "request_id",
    parent: "outstanding_cleanup_requests",
    unavailable: PROPOSAL_UNAVAILABLE,
    agree: [sameProject(PROPOSAL_SCOPE)],
  },
  {
    table: "outstanding_cleanup_proposals",
    column: "request_item_id",
    parent: "outstanding_cleanup_request_items",
    unavailable: PROPOSAL_UNAVAILABLE,
    agree: [
      sameProject(PROPOSAL_SCOPE),
      same("request_id", PROPOSAL_SCOPE),
      { parent: "examined_submission_id", reason: "清理提案對應的快照項目必須已被檢視。" },
    ],
  },
  {
    table: "outstanding_cleanup_proposals",
    column: "submission_id",
    parent: "outstanding_cleanup_submissions",
    unavailable: PROPOSAL_UNAVAILABLE,
    agree: [sameProject(PROPOSAL_SCOPE), same("request_id", PROPOSAL_SCOPE)],
  },
  {
    table: "outstanding_cleanup_proposal_evidence",
    column: "proposal_id",
    parent: "outstanding_cleanup_proposals",
    unavailable: "清理提案證據對應的提案發生衝突或不存在。",
    agree: [sameProject(PROPOSAL_EVIDENCE_SESSION)],
  },
  {
    table: "outstanding_cleanup_proposal_evidence",
    column: "session_id",
    parent: "sessions",
    unavailable: SESSION_UNAVAILABLE,
    agree: [sameProject(PROPOSAL_EVIDENCE_SESSION)],
  },
  {
    table: "agent_review_submissions",
    column: "request_id",
    parent: "agent_review_requests",
    unavailable: REVIEW_REQUEST_UNAVAILABLE,
    agree: [sameProject()],
  },
  // First of the table's references: a Session of another project would also be the wrong Session of the decision.
  {
    table: "agent_review_request_items",
    column: "item_id",
    parent: "session_decisions",
    when: { column: "item_kind", value: "decision" },
    optional: true,
    agree: [
      {
        own: "source_session_id",
        parent: "session_id",
        reason: "Agent 審查項目的來源 Session 與它引用的決策所屬的 Session 不一致。",
      },
    ],
  },
  {
    table: "agent_review_request_items",
    column: "request_id",
    parent: "agent_review_requests",
    unavailable: REVIEW_REQUEST_UNAVAILABLE,
    agree: [sameProject()],
  },
  {
    table: "agent_review_request_items",
    column: "knowledge_id",
    parent: "knowledge",
    unavailable: "Agent 審查項目引用的 Knowledge 發生衝突或不存在。",
    agree: [sameProject()],
  },
  // The permanent deletion of a candidate's Session leaves its id on the review of the candidate.
  {
    table: "agent_review_request_items",
    column: "source_session_id",
    parent: "sessions",
    optional: true,
    agree: [sameProject()],
  },
  {
    table: "report_summaries",
    column: "request_id",
    parent: "report_synthesis_requests",
    unavailable: REQUEST_UNAVAILABLE,
    agree: [sameProject()],
  },
  {
    table: "report_presentations",
    column: "summary_id",
    parent: "report_summaries",
    owner: true,
    travels: "報告呈現的原始版本發生衝突或不在匯入範圍。",
    unavailable: "報告呈現的原始版本發生衝突或不在匯入範圍。",
    agree: [],
  },
];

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
export function parentTableOf(table: ProjectDataTable, column: string): ProjectDataTable {
  const reference = referencesOf(table).find((candidate) => candidate.column === column);
  if (!reference) throw new Error(`${table}.${column} names no parent.`);
  return reference.parent;
}
