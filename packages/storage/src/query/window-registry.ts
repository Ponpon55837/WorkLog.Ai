import type { WindowId } from "@work-intelligence/core";

export interface WindowEntry {
  readonly id: WindowId;
  readonly file: string;
  readonly constant: string;
  readonly limit: number;
  readonly expression?: string;
  /** "exact": the window bounds work, not the answer; `boundedBy` says why every row is still returned. */
  readonly signal: "completeness" | "legacy-flag" | "exact" | "none";
  readonly boundedBy?: string;
  readonly resumable: boolean;
  readonly removedIn: 1 | 2 | 3 | 4 | "kept";
  readonly markerIn?: 1;
  readonly reason?: string;
  /** Further limits of the same read path (same file); each is checked against the source like the main one. */
  readonly also?: readonly { readonly constant: string; readonly limit: number; readonly expression?: string }[];
}

/** Every fixed window that cuts a read to "the newest N". Phase 3 ends with this list empty except for entries kept with a reason. */
export const WINDOW_REGISTRY: readonly WindowEntry[] = [
  {
    id: "attention.sources",
    file: "packages/storage/src/attention-service.ts",
    constant: "SOURCE_LIMIT",
    limit: 200,
    signal: "legacy-flag",
    resumable: false,
    removedIn: 3,
  },
  {
    id: "report.sessions",
    file: "packages/storage/src/report-service.ts",
    constant: "REPORT_SESSION_LIMIT",
    limit: 200,
    signal: "legacy-flag",
    resumable: false,
    removedIn: 3,
  },
  {
    id: "page.lateSessions",
    file: "packages/storage/src/knowledge-page-service.ts",
    constant: "LATE_CANDIDATE_LIMIT",
    limit: 200,
    signal: "legacy-flag",
    resumable: true,
    removedIn: 3,
  },
  {
    id: "knowledge.appliesTo.scan",
    file: "packages/storage/src/applies-to-match.ts",
    constant: "APPLIES_TO_SCAN_LIMIT",
    limit: 2000,
    signal: "completeness",
    resumable: false,
    removedIn: 3,
    markerIn: 1,
    reason:
      "Each read binds LIMIT + 1; the extra row sets a partial `scan_window` completeness on recall, work_get_context (including inferred-path Knowledge), the relaxed work_search_knowledge and file history (#612). A spent match budget is `work_budget` on the same window. Every entry a write or an import stores is compared; there is no per-entry skip.",
  },
  {
    id: "outstanding.relatedPending",
    file: "packages/storage/src/outstanding-item-service.ts",
    constant: "RELATED_PENDING_CANDIDATE_LIMIT",
    limit: 2000,
    signal: "legacy-flag",
    resumable: false,
    removedIn: 3,
  },
  {
    id: "candidates.overlap",
    file: "packages/storage/src/knowledge-candidate-overlap.ts",
    constant: "OVERLAP_SCAN_LIMIT",
    limit: 1000,
    signal: "completeness",
    resumable: false,
    removedIn: 3,
    markerIn: 1,
    reason:
      "Two scans, one for Knowledge and one for candidates, each binding LIMIT + 1; a cut sets `completeness` partial on the submit result, its replay and the Agent review context (#551).",
  },
  {
    id: "sessions.list.tests",
    file: "packages/storage/src/session-repository.ts",
    constant: "SESSION_EXAMINE_LIMIT",
    limit: 2000,
    signal: "exact",
    boundedBy:
      "A page that reaches it ends as `work_budget` with a cursor, so reading on returns every matching Session.",
    resumable: true,
    removedIn: "kept",
    reason:
      "A page of the Sessions list by cursor examines at most that many when a filter tests each row (verification, in progress, start or update day, text), so it can be short, even empty (#659).",
  },
  {
    id: "thread.walk",
    file: "packages/storage/src/query/link-candidates.ts",
    constant: "LINK_CANDIDATE_METER",
    limit: 2000,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "One request follows at most that many links of one thread. A longer thread is answered with `atLeast` and, on its item lists, a partial `work_budget` completeness.",
  },
  {
    id: "voidImpact.reports",
    file: "packages/storage/src/void-impact.ts",
    constant: "VOID_IMPACT_ROW_BYTES_BUDGET",
    limit: 104_857_600,
    also: [{ constant: "VOID_IMPACT_SOURCE_BUDGET", limit: 40_000 }],
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "The preview before a Session void reads every report of the project; past either budget it answers a lower bound with `work_budget` (#571). It never blocks the void.",
  },
  {
    id: "relatedWork.postings",
    file: "packages/storage/src/related-work-service.ts",
    constant: "POSTING_LIMIT",
    limit: 1000,
    signal: "legacy-flag",
    resumable: false,
    removedIn: 2,
  },
  {
    id: "knowledge.breadth",
    file: "packages/storage/src/knowledge-breadth.ts",
    constant: "BREADTH_SCAN_LIMIT",
    limit: 200,
    signal: "legacy-flag",
    resumable: false,
    removedIn: 3,
  },
  {
    id: "agentReview.snapshot",
    file: "packages/storage/src/agent-review-service.ts",
    constant: "MAX_SNAPSHOT_ITEMS",
    limit: 500,
    signal: "legacy-flag",
    resumable: false,
    removedIn: "kept",
    reason: "A review batch is bounded by design; the number left out is returned as `omitted`.",
  },
  {
    id: "cleanup.snapshot",
    file: "packages/storage/src/outstanding-cleanup-service.ts",
    constant: "MAX_SNAPSHOT_ITEMS",
    limit: 10000,
    signal: "legacy-flag",
    resumable: false,
    removedIn: "kept",
    reason: "A larger set is refused with `too_many_items`, never cut silently.",
  },
  {
    id: "search.weightedReferences",
    file: "packages/storage/src/search-repository.ts",
    constant: "WEIGHTED_REFERENCE_ROW_LIMIT",
    limit: 2000,
    signal: "completeness",
    resumable: false,
    removedIn: 2,
    markerIn: 1,
    reason:
      "Yes, it can miss a hit: path references are read newest first, so a file match that exists only in an older Session is dropped; one extra row is read and the cut is merged into the context's `completeness`.",
  },
  {
    id: "search.weightedPaths",
    file: "packages/storage/src/search-repository.ts",
    constant: "WEIGHTED_PATH_LIMIT",
    limit: 100,
    signal: "completeness",
    resumable: false,
    removedIn: 2,
    reason:
      "Yes, it can miss a hit: only the 100 heaviest inferred paths are compared, so Knowledge that matches only a lighter path is dropped; the cut is merged into the context's `completeness`. work_get_context cannot reach it today (inference reads at most 5 Sessions with at most 20 changed files each), so it reports for direct callers and for any change to those limits.",
  },
  {
    id: "search.continuation",
    file: "packages/storage/src/search-repository.ts",
    constant: "CONTINUATION_WINDOW",
    limit: 100,
    signal: "exact",
    boundedBy:
      "Only the first 100 ranked rows are re-ordered by continuation links; every row after them is appended in rank order (tests/storage/search-continuation-window.test.ts).",
    resumable: false,
    removedIn: "kept",
    reason: "A re-ranking window; ranked rows after it are returned unchanged, so nothing is dropped.",
  },
  {
    id: "graph.pathSearch",
    file: "packages/storage/src/graph-path-search.ts",
    constant: "PATH_SEARCH_BUDGET",
    limit: 1000,
    expression: "maxEdges: 1_000",
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "The one work budget of a recorded-relation path search: candidate relations read, valid or not, on one meter for both sides and every level (nodes follow, at most maxEdges + 2). A shortest-path proof costs the two explored balls, which no index makes proportional to the answer, so a single-shot search keeps a budget; resuming would carry both frontiers, larger than a cursor (R1). An answer not proven (no path, or a path not proven shortest) is `completeness` partial with `examined` = candidates read. The C4 gate records its baseline at L and its value is derived at the P2-6e acceptance; It is kept: whether a candidate relation is usable is known only once it is read, since no stored state says so of the other end. It is not a request input in Phase 1 (decided at C4 from how often L-tier queries end partial).",
  },
  {
    id: "graph.pathSearch.scan",
    file: "packages/storage/src/graph-path-search.ts",
    constant: "PATH_SEARCH_BUDGET",
    limit: 20000,
    expression: "maxScannedSessions: 20_000",
    signal: "completeness",
    resumable: false,
    removedIn: 2,
    reason:
      "A file's Sessions are found by scanning its project's live Sessions (json_each over changed files), charged in full before the read; a search that would pass 20,000 scanned Sessions stops that side with `completeness` partial, window graph.pathSearch.scan. It stands in for the missing file index: once session_paths (P2-6e) makes a file's Sessions an index range, they cost candidates on the graph.pathSearch meter and this budget goes.",
  },
  {
    id: "graph.pathDerived",
    file: "packages/storage/src/graph-builder.ts",
    constant: "PATH_SEARCH_LIMITS",
    limit: 500,
    expression: "maxNodes: 500, maxEdges: 1_000",
    also: [{ constant: "PATH_SEARCH_SESSION_LIMIT", limit: 200 }],
    signal: "completeness",
    resumable: false,
    removedIn: 2,
    reason:
      "With includeDerived the path search runs over the first page of the graph walk (200 Sessions, 500 nodes, 1,000 edges), because derived co-change edges are computed over the page's Sessions only; a page that is not the whole walk makes the answer `completeness` partial: a no-path answer is no evidence, a found path is not proven shortest. Phase 2 (P2-6d) derives co-change from the file index and this mode joins the recorded-relation search.",
  },
  {
    id: "context.supplementLinks",
    file: "packages/storage/src/context-recall-service.ts",
    constant: "CONTEXT_SUPPLEMENT_ITEMS_PER_SOURCE",
    limit: 2,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "The work_get_context supplements read, per source Session (at most three), its parents (one index range) with a limit of the slots of the source and its related Sessions (two merged ranges) with the slots left, each read's meter its limit plus one row per Session id already shown and range (decision 9; a Knowledge id is never a link endpoint, so it is not counted); a read cut short by links it may not use (voided, untracked, already shown) makes the context `completeness` partial (work_budget), with `examined` = links decided and `limit` = the sum of the read limits. It is kept: an ineligible link (voided, untracked, already shown) is known only once it is read; the bound is (limit + known) x the number of ranges.",
  },
  {
    id: "candidates.existingTitles",
    file: "packages/storage/src/knowledge-candidates.ts",
    constant: "EXISTING_KNOWLEDGE_CHAR_CAP",
    limit: 12000,
    signal: "legacy-flag",
    resumable: false,
    removedIn: "kept",
    reason: "A character budget for Agent context, reported as `existingKnowledgeOmitted`.",
  },
  {
    id: "attention.pages",
    file: "packages/storage/src/knowledge-page-service.ts",
    constant: "newest 200 Knowledge pages (attentionPages)",
    expression: "k.updated_at DESC, k.id DESC LIMIT 200",
    limit: 200,
    signal: "legacy-flag",
    resumable: false,
    removedIn: 3,
    reason:
      "Bounds only what is worked out from a page (a source to check, new Sessions): beyond it the source is `partial` and has no cursor. A page with a stored update request is listed wherever it stands, read through its partial index (#654).",
  },
  {
    id: "cleanup.completedAfterRequest",
    file: "packages/storage/src/outstanding-cleanup-service.ts",
    constant: "COMPLETED_AFTER_REQUEST_LIMIT",
    limit: 10,
    signal: "legacy-flag",
    resumable: false,
    removedIn: "kept",
    reason: "A sample of the newest Sessions; the exact `total` is returned next to it.",
  },
  {
    id: "candidates.existingTitleLists",
    file: "packages/storage/src/knowledge-candidates.ts",
    constant: "EXISTING_KNOWLEDGE_LIMITS",
    expression: "{ active: 300, archived: 100, rejected: 50, proposed: 30 }",
    limit: 300,
    also: [
      { constant: "EXISTING_KNOWLEDGE_LIMITS.archived", limit: 100, expression: "archived: 100" },
      { constant: "EXISTING_KNOWLEDGE_LIMITS.rejected", limit: 50, expression: "rejected: 50" },
      { constant: "EXISTING_KNOWLEDGE_LIMITS.proposed", limit: 30, expression: "proposed: 30" },
    ],
    signal: "legacy-flag",
    resumable: false,
    removedIn: 3,
    markerIn: 1,
    reason:
      "Title lists of existing Knowledge shown to the Agent, per state; the cut is reported as `existingKnowledgeOmitted` and gets a completeness marker in Phase 1 (#551).",
  },
  {
    id: "page.contextSessions",
    file: "packages/storage/src/knowledge-page-service.ts",
    constant: "CONTEXT_SESSION_LIMIT",
    limit: 60,
    signal: "legacy-flag",
    resumable: false,
    removedIn: 3,
    reason: "LIMIT + 1 on the page-context Session reads; the cut is flagged as truncation (#620).",
  },
  {
    id: "report.inProgress",
    file: "packages/storage/src/report-service.ts",
    constant: "REPORT_IN_PROGRESS_LIMIT",
    limit: 20,
    signal: "legacy-flag",
    resumable: false,
    removedIn: "kept",
    reason: "A sample of in-progress Sessions in a report; the exact total is returned next to it.",
  },
  {
    id: "sessions.searchRowBytes",
    file: "packages/storage/src/list-search-scan.ts",
    constant: "SESSION_SEARCH_ROW_BYTES",
    expression: "SESSION_SEARCH_ROW_BYTES = 4 * 1024 * 1024",
    limit: 4194304,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "A per-record byte cap of the Sessions text search; only a hand-written record above the write limits is skipped, counted as `searchSkippedRecords`. In `unresumable`, `examined` is the number of skipped records and `limit` the byte cap.",
  },
  {
    id: "search.pathRowBytes",
    file: "packages/storage/src/list-search-scan.ts",
    constant: "PATH_SEARCH_ROW_BYTES",
    expression: "PATH_SEARCH_ROW_BYTES = 4 * 1024",
    limit: 4096,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "A per-path byte cap of the recall path comparison; only a hand-written path above the write limits is skipped, with a partial completeness on recall and a relaxed Knowledge search. In `unresumable`, `examined` is the number of skipped paths and `limit` the byte cap.",
  },
  {
    id: "knowledge.appliesToRowBytes",
    file: "packages/storage/src/applies-to-match.ts",
    constant: "MAX_STORED_APPLIES_TO_JSON_BYTES",
    expression: "MAX_STORED_APPLIES_TO_ENTRIES * (6 * MAX_STORED_APPLIES_TO_ENTRY_LENGTH + 3) + 2",
    limit: 2457902,
    signal: "completeness",
    resumable: false,
    removedIn: 3,
    reason:
      "The load bound of a stored appliesTo list; every list a write or an import stores is within it (an import checks the import bound on the stored, compact value), so only a hand-edited row, or one an older version imported, is above it and not loaded, beside whatever cut the appliesTo scan. Phase 3 drops it: knowledge_applies reads no stored list, and such a row becomes a projection skip with its ID. In `unresumable`, `examined` is the number of such rows and `limit` the byte bound.",
  },
  {
    id: "knowledgePages.search",
    file: "packages/storage/src/knowledge-page-search.ts",
    constant: "PAGE_SEARCH_WORK_BUDGET",
    limit: 12_000_000,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "The command menu's text search of the current Knowledge pages reads them row by row on one meter (characters read, tokenized text 12 more each); past it the answer is `work_budget` partial and lists what it found. A menu read has nowhere to continue from: another word narrows it.",
  },
];
