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
    "Only the newest 2,000 Knowledge with appliesTo (or what the match budget allowed) were compared with the paths. Narrow: pass more specific paths, or find Knowledge by title with work_search_knowledge.",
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
  "outstanding.relatedPending":
    "Only the newest 2,000 pending items (or what the ranking budget allowed) were ranked; total counts those. List every pending item with work_list_outstanding_items.",
  "knowledge.breadth":
    "The share covers only the project's newest 200 Sessions with 1-20 changed files; nothing to do.",
  "report.sessions":
    "Only the newest 200 Sessions of the period are listed; counts still cover the period. Use a shorter period, or work_list_sessions with from, to and a cursor.",
};

export function completenessResource(): string {
  return [
    "# Completeness windows",
    "",
    "A partial completeness with unresumable { window, examined, limit } names the window that stopped the read. Per window: what was left unread, and what to do.",
    "",
    ...Object.entries(COMPLETENESS_WINDOW_ACTIONS).map(([window, action]) => `- ${window}: ${action}`),
  ].join("\n");
}
