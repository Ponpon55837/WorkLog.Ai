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

/** Every fixed window that cuts a read to "the newest N". The last phase ends with this list empty except for entries kept with a reason. */
export const WINDOW_REGISTRY: readonly WindowEntry[] = [
  {
    id: "attention.list",
    file: "packages/storage/src/attention-walk.ts",
    constant: "ATTENTION_EXAMINE_LIMIT",
    limit: 5000,
    signal: "exact",
    boundedBy: "A page that reaches it ends as `work_budget` with a cursor, so reading on returns every reminder.",
    resumable: true,
    removedIn: "kept",
    reason:
      "A page of what waits for a person examines at most that many reminders, so it can be short, even empty, when that many in a row were put away. The totals are counted apart from it (#659).",
  },
  {
    id: "report.sessions",
    file: "packages/storage/src/report-service.ts",
    constant: "REPORT_SESSION_LIMIT",
    limit: 200,
    signal: "completeness",
    resumable: true,
    removedIn: "kept",
    reason:
      "The first page of a period's Sessions. Every number counts the whole period, so the total beside the page is exact, and both readers go on from it: the Web by `GET /api/reports/lists/:list`, an Agent by the cursor of `work_get_report`. An Agent's one-piece answer (`view=full`) still stops here, which `completeness` says; an export has no such page (#659).",
  },
  {
    id: "page.lateSessions",
    file: "packages/storage/src/knowledge-page-service.ts",
    constant: "LATE_CANDIDATE_LIMIT",
    limit: 200,
    signal: "exact",
    boundedBy:
      "It bounds the late Sessions one read examines, of which it lists at most 60: `notListed.waiting` counts every one left from the kept state, and the token claims only what was listed.",
    resumable: true,
    removedIn: "kept",
    reason:
      "A page size: the read after a save or a mark starts where the last one stopped, so every late Session is listed exactly once (201 in four reads).",
  },
  {
    id: "knowledge.appliesTo.match",
    file: "packages/storage/src/applies-to-match.ts",
    constant: "APPLIES_TO_MATCH_UNIT_LIMIT",
    limit: 20_000_000,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "Every Knowledge whose appliesTo may cover a path is found by its key (knowledge_applies), whatever their number (#612). Each row is granted the ordinary cost of its own list, so only entries of an extraordinary matching cost spend the budget; the answer is then `work_budget`.",
  },
  {
    id: "outstanding.changedFiles",
    file: "packages/storage/src/applies-to-match.ts",
    constant: "MAX_STORED_CHANGED_FILES_JSON_BYTES",
    expression: "MAX_STORED_CHANGED_FILES_JSON_BYTES = 200 * (6 * MAX_CHANGED_PATH_LENGTH + 3) + 2",
    limit: 1200602,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "A per-record byte cap of related pending items: every pending item is scored, but a source Session's list of changed files above the read bound is not loaded, so its items score without their paths. In `unresumable`, `examined` is the number of such Sessions and `limit` the byte cap.",
  },
  {
    id: "candidates.overlap",
    file: "packages/storage/src/knowledge-candidate-overlap.ts",
    constant: "OVERLAP_BYTE_BUDGET",
    limit: 134_217_728,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "A candidate is compared with every Knowledge and candidate in scope. The bytes compared (a title and at most 4,000 characters of a body each) stop at a budget that more than 10,000 records of the greatest size fit in; past it the answer is `work_budget` partial (#659).",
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
      "A page of the Sessions list by cursor examines at most that many when a filter tests each row (verification, in progress, start or update day, or words the text index does not answer), so it can be short, even empty (#659).",
  },
  {
    id: "knowledge.breadth",
    file: "packages/storage/src/knowledge-breadth.ts",
    constant: "BREADTH_SCAN_LIMIT",
    limit: 200,
    signal: "exact",
    boundedBy: "The share is defined over these 200 Sessions; older ones are not part of the answer.",
    resumable: false,
    removedIn: "kept",
    reason:
      "The definition of a rule, not a cut: how wide an appliesTo is, is its share of the project's newest 200 Sessions with 1-20 changed files, so old work does not hide what is wide now. `appliesToBreadth.windowLimit` says the 200 wherever the share is given; `sessionCount`, `directSessions` and `areaSessions` beside it count every later Session.",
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
    id: "backfill.sources",
    file: "packages/storage/src/metadata-backfill-service.ts",
    constant: "METADATA_BACKFILL_SOURCE_LIMIT",
    limit: 500,
    signal: "legacy-flag",
    resumable: false,
    removedIn: "kept",
    reason:
      "A request takes a bounded batch of the newest gaps; `notCollected` says the gaps it left out, on every receipt that could be read as the end of the work, and another request takes them.",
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
      "The one work budget of a path search: candidate relations read, valid or not, on one meter for both sides and every level (nodes follow, at most maxEdges + 2). A shortest path costs the two explored balls, which no index makes proportional to the answer, so a single-shot search keeps a budget; resuming would carry both frontiers, larger than a cursor (R1). The first shared node closes a shortest path, so an answer the budget ended is always no path found yet: `completeness` partial with `examined` = candidates read. It is kept: whether a candidate relation is usable is known only once it is read, since no stored state says so of the other end. It is not a request input.",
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
    reason:
      "A character budget for Agent context; the exact numbers left out are in `existingKnowledgeOmitted`, by status.",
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
    removedIn: "kept",
    reason:
      "A quota per status, so no status uses up the room of another in a hint against repeating a title (#551). `existingKnowledgeOmitted` has the exact number left out by status; active and archived ones are read on with work_search_knowledge, and every candidate is compared with all of them, rejected and proposed ones included, when it is submitted.",
  },
  {
    id: "page.contextSessions",
    file: "packages/storage/src/knowledge-page-service.ts",
    constant: "CONTEXT_SESSION_LIMIT",
    limit: 60,
    signal: "completeness",
    resumable: true,
    removedIn: "kept",
    reason:
      "A page size. A page never written reads on with `completeness.nextCursor`; a written page has no cursor, and its next read after a save or a mark lists what was left (61 new in two reads). `notListed` counts what was left. In `unresumable`, `examined` is the number of Sessions listed, fewer than the limit when the 12,000 characters ran out first (#620).",
  },
  {
    id: "report.inProgress",
    file: "packages/storage/src/report-service.ts",
    constant: "REPORT_IN_PROGRESS_LIMIT",
    limit: 20,
    signal: "legacy-flag",
    resumable: true,
    removedIn: "kept",
    reason:
      "The first in-progress Sessions of a report, with the exact total next to them; the Web goes on from them by `GET /api/reports/lists/:list` (#659).",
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
      "A per-record byte cap of the Agent's Sessions text search; only a hand-written record above the write limits is skipped, counted as `searchSkippedRecords`. In `unresumable`, `examined` is the number of skipped records and `limit` the byte cap.",
  },
  {
    id: "knowledge.searchRowBytes",
    file: "packages/storage/src/list-search-scan.ts",
    constant: "KNOWLEDGE_SEARCH_ROW_BYTES",
    expression: "KNOWLEDGE_SEARCH_ROW_BYTES = 256 * 1024",
    limit: 262144,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "A per-record byte cap of the Agent's Knowledge text search, as `sessions.searchRowBytes` is of the Sessions search.",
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
  {
    id: "agentReview.completionPages",
    file: "packages/storage/src/agent-review-service.ts",
    constant: "MAX_COMPLETION_PAGES",
    limit: 12,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "The first pages a finished Agent review touched, stored with the total of them when it finished. What waits later is another list, so this one has no next page: the pages that still wait are in `pendingRequests.knowledgePages` and on the Web's Pages tab (#659).",
  },
  {
    id: "insights.hotspots",
    file: "packages/storage/src/hotspot-repository.ts",
    constant: "HOTSPOT_LIST_LIMIT",
    limit: 100,
    signal: "completeness",
    resumable: false,
    removedIn: "kept",
    reason:
      "The first paths of a ranking, 20 unless the caller asks for up to 100. A ranking moves with every Session, so it has no next page: `total` counts all its paths in the same snapshot, and a period or a search narrows it. In `unresumable`, `examined` and `limit` are the paths asked for and listed (#659).",
  },
];
