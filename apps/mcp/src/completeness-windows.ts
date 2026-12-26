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
    "The overlap check compared only the newest 1,000 Knowledge or candidates. Search the title with work_search_knowledge before proposing.",
  "graph.pathSearch":
    "The relation search ran out of budget: found: false is not evidence, and a path found is real but not proven shortest. Try endpoints closer together.",
  "graph.pathSearch.scan": "A file's Sessions passed 20,000 scanned Sessions: as graph.pathSearch.",
  "graph.pathDerived":
    "With includeDerived the search ran over a cut graph: as graph.pathSearch, or search again without includeDerived.",
  "context.supplementLinks":
    "Some links of the shown Sessions were not decided. Read a Session's links with work_get_session and its linksCursor.",
  "sessions.searchRowBytes":
    "A record above the stored-size limits was skipped by the text search; nothing to do, the answer may miss it.",
  "search.pathRowBytes": "A stored path above 4 KiB was not compared; nothing to do, the answer may miss it.",
  "search.weightedReferences":
    "Inferred Knowledge read only the newest 2,000 path references. Pass the files you will change as paths to match Knowledge directly.",
  "search.weightedPaths":
    "Inferred Knowledge compared only the 100 heaviest inferred paths: as search.weightedReferences.",
  "outstanding.relatedPending":
    "Only the newest 2,000 pending items (or what the ranking budget allowed) were ranked; total counts those. List every pending item with work_list_outstanding_items.",
  "report.sessions":
    "Only the newest 200 Sessions of the period are listed; counts still cover the period. Use a shorter period, or work_list_sessions with from, to and a cursor.",
  "voidImpact.reports": "No MCP answer has it; only the web preview before a Session void.",
  "knowledgePages.search": "No MCP answer has it; only the web command menu.",
  "thread.walk": "No MCP answer has it; only the web's threads.",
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
