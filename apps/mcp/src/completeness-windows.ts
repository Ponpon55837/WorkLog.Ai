import { AGENT_REVIEW_UNCHECKED_GUIDANCE } from "@work-intelligence/storage";

export const COMPLETENESS_RESOURCE_URI = "work-intelligence://agent/completeness";

/**
 * For each scan window that can mark an Agent's answer partial: what it left unread and what the Agent can do. The
 * general rule lives once in the operation index; this is read on demand.
 *
 * @internal test-only (exported so tests compare its keys with WINDOW_REGISTRY)
 */
export const COMPLETENESS_WINDOW_ACTIONS: Readonly<Record<string, string>> = {
  "page.versions": "Older Knowledge page versions: pass nextCursor as cursor.",
  "knowledge.appliesTo.scan":
    "scan_window: only the newest 2,000 Knowledge with appliesTo were compared; other paths read the same rows, so find older Knowledge by title with work_search_knowledge. work_budget: the match budget ran out; pass fewer, more specific paths.",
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
};

/** For `overWriteLimits` (the reason `over_write_limits` when nothing else cut the read): the data's state, not the query's. */
const OVER_WRITE_LIMITS_ACTION =
  "overWriteLimits { knowledgeIds, more } (alone: reason over_write_limits): these Knowledge have appliesTo entries over the write limits (imported or older data) that no query compares; another path or a retry gives the same answer. Fix each with work_update_knowledge; more: true names others after that.";

export function completenessResource(): string {
  return [
    "# Completeness windows",
    "",
    "A partial completeness with unresumable { window, examined, limit } names the window that stopped the read, and reason says how (scan_window or work_budget). Per window: what was left unread, and what to do.",
    "",
    ...Object.entries(COMPLETENESS_WINDOW_ACTIONS).map(([window, action]) => `- ${window}: ${action}`),
    "",
    "## overWriteLimits",
    "",
    OVER_WRITE_LIMITS_ACTION,
    "",
    "## Agent review: unchecked",
    "",
    "work_request_agent_review's unchecked counts Knowledge whose staleness was not computed (never in omittedCount); its reason is built from these lines:",
    "",
    `- comparisonBudget: ${AGENT_REVIEW_UNCHECKED_GUIDANCE.comparisonBudget}`,
    `- entriesOverWriteLimits: ${AGENT_REVIEW_UNCHECKED_GUIDANCE.entriesOverWriteLimits}`,
    `- ${AGENT_REVIEW_UNCHECKED_GUIDANCE.noRetry}`,
  ].join("\n");
}
