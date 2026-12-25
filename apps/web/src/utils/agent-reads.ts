import { t, type MessageKey } from "../i18n";

/** What each reading tool does, in the words of the pages; the tool name itself is only a tooltip. */
const ACTION_KEYS: Readonly<Record<string, MessageKey>> = {
  work_get_context: "systemStatus.agentReadActionContext",
  work_recall: "systemStatus.agentReadActionContext",
  work_get_session: "systemStatus.agentReadActionSession",
  work_list_sessions: "systemStatus.agentReadActionSessions",
  work_get_knowledge_history: "systemStatus.agentReadActionKnowledge",
  work_get_knowledge_candidate_context: "systemStatus.agentReadActionKnowledge",
  work_get_knowledge_page_context: "systemStatus.agentReadActionPage",
  work_get_project_status: "systemStatus.agentReadActionProject",
  work_get_report: "systemStatus.agentReadActionReport",
  work_get_report_context: "systemStatus.agentReadActionReport",
  work_get_file_history: "systemStatus.agentReadActionFile",
  work_get_graph: "systemStatus.agentReadActionGraph",
  work_get_graph_path: "systemStatus.agentReadActionGraph",
  work_list_outstanding_items: "systemStatus.agentReadActionOutstanding",
  work_get_agent_review_context: "systemStatus.agentReadActionRequests",
  work_get_metadata_backfill_context: "systemStatus.agentReadActionRequests",
  work_get_outstanding_cleanup_context: "systemStatus.agentReadActionRequests",
  work_list_metadata_backfill_requests: "systemStatus.agentReadActionRequests",
  work_list_outstanding_cleanup_requests: "systemStatus.agentReadActionRequests",
  work_list_report_synthesis_requests: "systemStatus.agentReadActionRequests",
  work_preview_handoff_import: "systemStatus.agentReadActionPreview",
  work_preview_metadata_backfill: "systemStatus.agentReadActionPreview",
};

export function agentReadActionKey(tool: string): MessageKey {
  return ACTION_KEYS[tool] ?? "systemStatus.agentReadActionOther";
}

/** The Agent's product name for the client name it connected with; a client the App does not know keeps its own. */
export function agentClientName(client: string): string {
  if (client.startsWith("claude")) return t("usage.agentClaudeCode");
  if (client.startsWith("codex")) return t("usage.agentCodex");
  return client;
}
