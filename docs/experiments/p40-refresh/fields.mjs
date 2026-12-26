// 欄位表：每張匯出表每一欄屬於哪一類。其他規則（配發的 trigger、內容比較、上層、被清空的引用、刪除紀錄的表、推導欄）
// 全部從這裡產生，別處不再列欄位。
//
//   id       主鍵
//   project  所屬專案（檔案的原始 ID；匯入時可能改掛）
//   parent   上層：上層沒了這一列也沒了            欄位>表
//   ref      引用：對象永久刪除時只清空，列留著     欄位>表（有紀錄 cleared_refs；邏輯值 = 欄位 ?? 紀錄）
//   names    提到別列的 ID，不從屬也不清空
//   content  內容：變了就是一個新版本
//   state    狀態時間：內容只看有沒有值
//   place    位置與字樣：由所屬 Session 的清單決定
//   time     寫入時間，不是內容
//   local    這台自己的（不採檔案的）
//   derived  由別的列算出來，唯一寫入者是那支推導
//
// 合併方式：version 版本向量；once 建立後不變，ID 相同就是同一列；其他名稱是既有的逐表規則（不在這次改動內）。
const T = (merge, spec) => ({ merge, ...parse(spec) });
function parse(spec) {
  const columns = new Map();
  const to = {};
  for (const part of spec.split("|")) {
    const [kind, ...names] = part.trim().split(/\s+/);
    for (const name of names) {
      const [column, target] = name.split(">");
      if (columns.has(column)) throw new Error(`Twice in the field table: ${column}`);
      columns.set(column, kind);
      if (target) to[column] = target;
    }
  }
  return { columns, to };
}

export const FIELDS = {
  projects: T(
    "never merged",
    "id id | local name root_path status last_ingested_at repository_url | time created_at updated_at",
  ),
  sessions: T(
    "version",
    `id id | project project_id | names external_session_id
    | content idempotency_key title summary work_summary_json status execution_status completed_at commit_sha git_branch
      changed_files_json changed_files_provenance_json changed_file_changes_json changed_files_confirmed verification_json
      void_reason started_at agent_client agent_model
    | state voided_at | time created_at updated_at content_updated_at | derived redaction_count`,
  ),
  work_events: T("once", "id id | parent session_id>sessions | content type summary details_json | time occurred_at"),
  raw_snapshots: T(
    "once",
    "id id | parent session_id>sessions | project project_id | content kind content | local source_path | time captured_at",
  ),
  evidence: T(
    "state change",
    `id id | parent session_id>sessions | project project_id | content kind reference summary void_reason
    | state voided_at | time captured_at state_changed_at`,
  ),
  void_audit: T(
    "once",
    "id id | parent session_id>sessions | project project_id | names target_id | content target_type action reason | time occurred_at",
  ),
  session_verification_updates: T(
    "once",
    "id id | parent session_id>sessions | content source previous_json resulting_json | time created_at",
  ),
  session_links: T(
    "later change",
    `id id | parent session_id>sessions related_session_id>sessions | content relation source
    | state removed_at | time created_at changed_at`,
  ),
  knowledge: T(
    "version",
    `id id | project project_id | ref session_id>sessions supersedes_id>knowledge
    | content idempotency_key kind title body tags_json references_json status applies_to_json
    | derived last_confirmed_at last_confirmed_session_id review_json
    | local convention_confirmed_at convention_withdrawal_json | time created_at updated_at`,
  ),
  session_decisions: T(
    "version",
    `id id | parent session_id>sessions | project project_id
    | ref knowledge_id>knowledge review_request_id>agent_review_requests
    | content origin review_status reviewed_by review_reason | state reviewed_at | place position text retired_at`,
  ),
  knowledge_pages: T(
    "version",
    `id id | project project_id | content title question
    | derived sections_json version sourced_through last_author | ref checked_through_session_id>sessions
    | names covered_through_session_id | local covered_through_completed_at slug | time created_at updated_at`,
  ),
  knowledge_page_versions: T(
    "once",
    `id id | parent page_id>knowledge_pages | project project_id | names read_from_session_id
    | content title question sections_json author idempotency_key | local version | time created_at read_from_completed_at`,
  ),
  knowledge_page_update_requests: T(
    "smaller answer",
    "id id | parent page_id>knowledge_pages | project project_id | content answered_by | time requested_at",
  ),
  session_diagrams: T(
    "state change",
    `id id | parent session_id>sessions | project project_id
    | content idempotency_key title kind format_version source void_reason | state voided_at | time created_at state_changed_at`,
  ),
  knowledge_audit: T(
    "once",
    "id id | parent knowledge_id>knowledge | project project_id | content action before_json after_json changed_fields_json | local sequence | time occurred_at",
  ),
  knowledge_feedback: T(
    "earlier time, earlier withdrawal",
    `id id | parent knowledge_id>knowledge session_id>sessions | project project_id
    | content kind seen_json | state reversed_at | time occurred_at`,
  ),
  knowledge_candidate_requests: T(
    "request",
    `id id | project project_id | content status failure_reason source_session_ids_json
    | derived candidate_count | time requested_at started_at completed_at`,
  ),
  knowledge_candidates: T(
    "later time",
    `id id | parent request_id>knowledge_candidate_requests | project project_id
    | ref session_id>sessions knowledge_id>knowledge review_request_id>agent_review_requests
    | content kind title body tags_json references_json applies_to_json rationale status reviewed_by review_reason
    | local overlaps_json | time created_at decided_at`,
  ),
  report_synthesis_requests: T(
    "request",
    `id id | project project_id | content idempotency_key scope_type period range_from range_to time_zone
      calendar_json calendar_key status failure_reason source_session_ids_json | time requested_at started_at completed_at`,
  ),
  report_presentations: T(
    "once",
    "id id | parent summary_id>report_summaries | content revision state_json actor | time created_at",
  ),
  attention_preferences: T(
    "local",
    "id id | project project_id | names source_id | content kind source_revision revision | local state snoozed_until | time updated_at",
  ),
  report_summaries: T(
    "once",
    `id id | parent request_id>report_synthesis_requests | project project_id
    | content period range_from range_to title executive_summary themes_json highlights_json verification_json comparison_json risks_json
      decisions_json next_steps_json source_session_ids_json generated_by_agent generated_by_model prompt_version calendar_key | time created_at`,
  ),
  metadata_backfill_requests: T(
    "request",
    `id id | project project_id | content idempotency_key scope_type status failure_reason
      source_session_ids_json | time requested_at started_at completed_at`,
  ),
  session_summary_updates: T(
    "once",
    "id id | parent session_id>sessions | content idempotency_key mode summary previous_summary resulting_summary | time created_at",
  ),
  session_work_summary_updates: T(
    "once",
    `id id | parent session_id>sessions | content idempotency_key mode work_summary_json
      previous_work_summary_json resulting_work_summary_json | time created_at`,
  ),
  outstanding_items: T(
    "version",
    "id id | parent source_session_id>sessions | project project_id | content status | place position text retired_at | time created_at updated_at",
  ),
  outstanding_item_events: T(
    "once",
    `id id | parent item_id>outstanding_items cleanup_request_id>outstanding_cleanup_requests
      cleanup_proposal_id>outstanding_cleanup_proposals | project project_id | names actor_session_id | content from_status to_status source | time created_at`,
  ),
  outstanding_cleanup_requests: T(
    "request",
    "id id | project project_id | content idempotency_key status | derived item_count | time requested_at completed_at",
  ),
  outstanding_cleanup_submissions: T(
    "once",
    "id id | parent request_id>outstanding_cleanup_requests | project project_id | content idempotency_key payload_hash | time created_at",
  ),
  outstanding_cleanup_request_items: T(
    "examined wins",
    `id id | parent request_id>outstanding_cleanup_requests item_id>outstanding_items source_session_id>sessions
      examined_submission_id>outstanding_cleanup_submissions | project project_id
    | content position text source_fingerprint | time item_updated_at source_updated_at source_completed_at`,
  ),
  outstanding_cleanup_proposals: T(
    "later time",
    `id id | parent request_id>outstanding_cleanup_requests request_item_id>outstanding_cleanup_request_items
      submission_id>outstanding_cleanup_submissions | project project_id | content target_status reason review_status kind | time created_at decided_at`,
  ),
  outstanding_cleanup_proposal_evidence: T(
    "once",
    `id id | parent proposal_id>outstanding_cleanup_proposals session_id>sessions | project project_id
    | content session_fingerprint | time session_updated_at session_completed_at`,
  ),
  agent_review_requests: T(
    "request",
    `id id | project project_id | content idempotency_key status failure_reason completion_pages_json
    | derived item_count omitted_count | time requested_at started_at completed_at`,
  ),
  agent_review_submissions: T(
    "once",
    "id id | parent request_id>agent_review_requests | project project_id | content idempotency_key payload_hash results_json | time created_at",
  ),
  agent_review_request_items: T(
    "later time",
    `id id | parent request_id>agent_review_requests | project project_id
    | names item_id source_session_id submission_id knowledge_id | content item_kind position fingerprint verdict outcome reason decision_sequence
    | time decided_at overturned_at`,
  ),
  report_summary_replacements: T(
    "once",
    "id id | names replaced_id replaced_by_id | project project_id | content period range_from range_to calendar_key",
  ),
};

/** 上層由列的值決定、欄位表一格寫不下的兩張。 */
const ATTENTION = {
  decision: "session_decisions",
  knowledge: "knowledge",
  knowledge_page: "knowledge_pages",
  synthesis: "report_synthesis_requests",
  backfill: "metadata_backfill_requests",
  cleanup: "outstanding_cleanup_requests",
};
export const MORE_PARENTS = {
  attention_preferences: (row) => (ATTENTION[row.kind] ? [[ATTENTION[row.kind], row.source_id]] : []),
  agent_review_request_items: (row) => (row.item_kind === "decision" ? [["sessions", row.source_session_id]] : []),
};

export const columnsOf = (table, ...kinds) =>
  [...FIELDS[table].columns].filter(([, kind]) => kinds.includes(kind)).map(([column]) => column);
/** 帶版本的表，與它們的內容欄（引用用邏輯值比）。 */
export const VERSIONED = Object.keys(FIELDS).filter((table) => FIELDS[table].merge === "version");
/** 知識頁的檢查游標不是內容（使用者裁定：進度不取最大值）。 */
export const contentColumns = (table) =>
  columnsOf(table, "content", "state", ...(table === "knowledge_pages" ? [] : ["ref"]));
export const refsOf = (table) =>
  columnsOf(table, "ref").map((column) => ({ table, column, target: FIELDS[table].to[column] }));
export const REFS = Object.keys(FIELDS).flatMap(refsOf);
export const parentsOf = (table, row) =>
  [
    ...columnsOf(table, "parent").map((column) => [FIELDS[table].to[column], row[column]]),
    ...columnsOf(table, "project").map((column) => ["projects", row[column]]),
    ...(MORE_PARENTS[table]?.(row) ?? []),
  ].filter(([, id]) => typeof id === "string");
/** 刪除紀錄記的表：專案、只有專案這一個上層的表，和人可以單獨刪掉的報告。 */
export const RECORDED = [
  ...Object.keys(FIELDS).filter((table) => columnsOf(table, "parent").length === 0 && !(table in MORE_PARENTS)),
  "report_summaries",
];

/** 欄位表與匯出欄位、外鍵對不上就停。 */
export function assertComplete(exportColumns, foreignKeys) {
  const wrong = [];
  for (const [table, columns] of Object.entries(exportColumns)) {
    const mine = FIELDS[table]?.columns;
    if (!mine) wrong.push(`no table ${table}`);
    else {
      for (const column of columns) if (!mine.has(column)) wrong.push(`${table}.${column} has no kind`);
      for (const column of mine.keys()) if (!columns.includes(column)) wrong.push(`${table}.${column} is not exported`);
      for (const { column, target, on_delete: action } of foreignKeys(table)) {
        const kind = mine.get(column);
        const fits =
          target === "projects"
            ? kind === "project"
            : action === "SET NULL"
              ? kind === "ref" || (table === "agent_review_request_items" && kind === "names")
              : kind === "parent";
        if (!fits) wrong.push(`${table}.${column} -> ${target} [${action}] is ${kind}`);
      }
    }
  }
  if (wrong.length > 0) throw new Error(`The field table does not fit the product:\n${wrong.join("\n")}`);
}
if (process.argv[2] === "print") {
  for (const [table, { merge, columns }] of Object.entries(FIELDS)) {
    const by = Map.groupBy([...columns], ([, kind]) => kind);
    console.log(
      `| ${table} | ${merge} | ${[...by].map(([kind, list]) => `${kind}: ${list.map(([c]) => c + (FIELDS[table].to[c] ? `→${FIELDS[table].to[c]}` : "")).join(", ")}`).join("; ")} |`,
    );
  }
  console.log(
    `\nversioned: ${VERSIONED.join(", ")}\nrecorded: ${RECORDED.join(", ")}\nrefs: ${REFS.map((r) => `${r.table}.${r.column}`).join(", ")}`,
  );
}
