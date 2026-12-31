import { AGENT_REVIEW_UNCHECKED_GUIDANCE } from "@work-intelligence/storage";

export const COMPLETENESS_RESOURCE_URI = "work-intelligence://agent/completeness";

/**
 * For each scan window that can mark an Agent's answer partial: what it left unread and what the Agent can do. The
 * general rule lives once in the operation index; this is read on demand.
 *
 * @internal test-only (exported so tests compare its keys with WINDOW_REGISTRY)
 */
export const COMPLETENESS_WINDOW_ACTIONS: Readonly<Record<string, string>> = {
  "knowledge.appliesTo.match":
    "The match budget ran out on stored appliesTo entries of an extraordinary cost, and the Knowledge after them was not compared. Find it by title with work_search_knowledge.",
  "candidates.overlap":
    "The overlap check ran out of its work budget and left Knowledge or candidates uncompared. Search the title with work_search_knowledge before proposing.",
  "graph.pathSearch":
    "The relation search ran out of budget: found: false is not evidence. Try endpoints closer together.",
  "context.supplementLinks":
    "Some links of the shown Sessions were not decided. Read a Session's links with work_get_session and its linksCursor.",
  "sessions.searchRowBytes":
    "A Session above the stored-size limits was skipped. Search the same words with work_search, which reads it by whole words; a voided one it leaves out too.",
  "knowledge.searchRowBytes":
    "A Knowledge record above the stored-size limits was skipped. Search the same words with work_recall, which reads an active one by whole words.",
  "search.pathRowBytes":
    "A stored path above 4 KiB was not compared. Search whole words of the path with work_recall and q, not paths.",
  "outstanding.changedFiles":
    "Every pending item was ranked, but some source Sessions store too long a list of changed files to compare: their items were ranked without paths, and total may miss them. List every pending item with work_list_outstanding_items.",
  "report.sessions":
    "Only the newest 200 Sessions of the period are listed; counts still cover the period. Use a shorter period, or work_list_sessions with from, to and a cursor.",
  "page.contextSessions":
    "A Knowledge page read had no room for more Sessions. notListed counts them; its notes say how to read on.",
  "agentReview.completionPages":
    "Only the first 12 pages the review touched are named; total counts all. work_get_context names pages that wait, 10 at a time.",
  "knowledgePages.search": "No MCP answer has it; only the web command menu.",
  "insights.hotspots": "No MCP answer has it; only REST and the web's hotspots.",
};

export function completenessResource(): string {
  return [
    "# Completeness windows",
    "",
    "A partial completeness with unresumable { window, examined, limit } names the window that stopped the read, and reason says how (scan_window or work_budget). Per window: what was left unread, and what to do.",
    "",
    ...Object.entries(COMPLETENESS_WINDOW_ACTIONS).map(([window, action]) => `- ${window}: ${action}`),
    "",
    "## Pending projections",
    "",
    "projection names the index furthest behind, alsoPending any others. session_paths in either: whether later work changed what Knowledge covers was not told in full, so check Knowledge without possiblyStale against the code too.",
    "",
    "## Agent review: unchecked",
    "",
    "work_request_agent_review's unchecked says that Knowledge later work put in doubt could not be told in full (never in omittedCount); by its completeness.reason, its reason is:",
    "",
    `- behind, rebuilding: ${AGENT_REVIEW_UNCHECKED_GUIDANCE.notReady}`,
    `- newer_version: ${AGENT_REVIEW_UNCHECKED_GUIDANCE.newerVersion}`,
    `- skipped: ${AGENT_REVIEW_UNCHECKED_GUIDANCE.skipped}`,
  ].join("\n");
}
