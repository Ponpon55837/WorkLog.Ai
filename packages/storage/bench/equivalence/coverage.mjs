/**
 * The coverage of the read-paths work baseline by the Equivalence case table: for each case of the baseline (a read
 * behaviour x its parameters x its fixture), the Equivalence case that reads the same behaviour with the same
 * parameters, or the reason it has none. The table is closed by a set difference, not by a list of methods someone
 * remembered: a test reads the baseline's case names from its source and requires
 * names(read-paths) ⊆ keys(table) ∧ keys(table) ⊆ names(read-paths), every `case` to be a case, and every `gap`
 * to say what is missing. O(|names|). A case of the baseline that only differs in the size of its fixture reads the
 * same behaviour, so it is covered by the case that reads it on the tiers; one only a pressure fixture can trigger is
 * `stress`, which the ledger guards (the ruling gives it no endpoint number this round).
 *
 * - case: the Equivalence case that reads the same behaviour with the same parameters
 * - gap: a behaviour or a parameter the tiers' data cannot show; the need is the evidence still to supply
 * - stress: a pressure fixture; only the ledger guards it
 * - write: the case writes, so the read endpoint does not measure it
 * - outside: not a read of the store (runtime files, the API's exports, a backup)
 * @typedef {{ case: string } | { gap: string } | { stress: true } | { write: true } | { outside: string }} Coverage
 * @type {Readonly<Record<string, Coverage>>}
 */
export const READ_PATHS_COVERAGE = {
  "getContext (large report source request)": { gap: "a report synthesis request with many pending sources" },
  "report fixed-source context page": { gap: "an open report synthesis request (the tiers' one is completed)" },
  "report Agent context budget": { gap: "an open Agent review request (every request of the tiers is completed)" },
  "report Agent context later page": { gap: "an open Agent review request (every request of the tiers is completed)" },
  "getAttention (suppressed preferences)": { gap: "persisted attention preferences (the suppressed view)" },
  "exportReportPresentation (snapshot and Markdown)": { case: "exportReportPresentation" },
  "getReportPresentation (version and source gate)": { case: "report.presentationHistory" },
  "getRelatedWork (file overlap)": { case: "relatedWork" },
  "getAttention (mixed sources)": { case: "attention" },
  "getAttention (600 Knowledge with appliesTo \u00d7 5,000 Sessions, cache miss after a write)": { stress: true },
  "getSessionDetail (200 architecture nodes)": { stress: true },
  "getSessionDetailForAgent (full + revision, 200 nodes)": { case: "getSessionDetailForAgent (full)" },
  "getSessionDetailForAgent (unchanged knownRevision, 200 nodes)": {
    case: "getSessionDetailForAgent (unchanged revision)",
  },
  "getSessionProjection (completion, 200 nodes omitted)": { case: "getSessionDetailForAgent (completion)" },
  "getSessionProjection (handoff, 200 nodes omitted)": { case: "getSessionDetailForAgent (handoff)" },
  "getSessionProjection (selected native source)": { gap: "a Session with a native source to select (select: [...])" },
  "listSessionsPage (default)": { case: "sessions.list" },
  "listSessionsPage (page 50)": { case: "sessions.list (all projects)" },
  "listSessionsPage (date range)": { gap: "a date-range filter without a project" },
  "listSessionsPage (project + range)": { gap: "a project plus date-range filter" },
  "listSessionsPage (query)": { case: "sessions.list (query)" },
  "listSessionsPage (query, no match)": { gap: "a query with no match (an empty answer on both sides proves nothing)" },
  "listSessionDigests (page 100 + pending items)": { case: "sessions.digests (page 100 + pending items)" },
  "listSessionsForAgent (commitSha prefix)": { gap: "a commitSha prefix filter" },
  getDashboardSummary: { case: "dashboard.summary" },
  "getReport week": { case: "report (week)" },
  "getReport (in-progress verification)": { gap: "a project-filtered week report with an in-progress verification" },
  "getReport month": { case: "report (month)" },
  "getReport year": { case: "report" },
  getContext: { gap: "getContext with no arguments" },
  "metadata follow-up counts": { case: "countMetadataBackfillFollowUps" },
  "first read after 5,000 dirty documents": { case: "search (first read after a dirty document)" },
  "requestKnowledgeCandidates selection": { write: true },
  "getContext with knowledge backlog (cold token)": { gap: "a Knowledge backlog token, cold" },
  "getContext with knowledge backlog (warm token)": { gap: "a Knowledge backlog token, warm" },
  "getContext (project with pages)": { gap: "getContext on a project with Knowledge pages" },
  "getContext (related pending items)": { gap: "getContext with related pending items" },
  "getContext (paths, appliesTo-matched Knowledge)": { case: "knowledge.appliesTo (getContext)" },
  "getContext (task only, no inference)": { case: "getContext (task)" },
  "getContext (task only, inferred-path Knowledge)": {
    gap: "getContext with a task whose inferred paths match Knowledge",
  },
  "weighted appliesTo scan (2,000 Knowledge x 10 globs, 100 files)": { stress: true },
  "finalizeSession (related pending reminder)": { write: true },
  "finalizeSession (changed files, Knowledge review)": { write: true },
  "listKnowledgePages (staleness)": { case: "knowledgePages.list" },
  "finalizeSession (knowledge page reminder)": { write: true },
  "MCP guarded finalize (schema check)": { write: true },
  "getMcpRuntimeStatus (cached identity)": { outside: "runtime lease files, not the store" },
  "getMcpRuntimeStatus (286 expired leases)": { outside: "runtime lease files, not the store" },
  "registerMcpProcess (286 expired leases)": { outside: "runtime lease files, not the store" },
  "getKnowledgePageContext (review)": { case: "getKnowledgePageContext" },
  "getKnowledgePageContext (review-only)": { case: "getKnowledgePageContext (review only)" },
  "getKnowledgePageContext (not_found diagnostics)": { gap: "a page slug that does not exist (not_found diagnostics)" },
  "getKnowledgePageContext (review, cursor near newest)": { gap: "a review cursor near the newest entry" },
  "listSessionDecisions (pending)": { case: "listSessionDecisions (pending)" },
  "listOutstandingItems (pending)": { case: "outstanding.list" },
  "listOutstandingItems (source date range)": { gap: "an outstanding-item source date range" },
  "listOutstandingCleanupRequests (page 5)": { gap: "an outstanding cleanup request" },
  "getOutstandingCleanupContext (first page)": { gap: "an outstanding cleanup request" },
  "listOutstandingCleanupProposals (page 100)": { gap: "an outstanding cleanup request with proposals" },
  search: { case: "search" },
  "recall (month range)": { gap: "recall with a month range" },
  "recall (synonym expansion)": { gap: "recall that expands synonyms" },
  "recall (20 Knowledge hits with staleness)": { case: "recall" },
  "recall (paths, appliesTo)": { case: "knowledge.appliesTo (recall)" },
  "recall evaluator (snapshot + MCP recall/context)": { outside: "the MCP recall evaluator, not a read of the store" },
  "searchKnowledge (staleness)": { case: "knowledge.list" },
  "searchKnowledgeForAgent (relaxed fallback)": {
    gap: "a Knowledge query the strict search misses (the relaxed fallback)",
  },
  "matchingProjects (unregistered subfolder)": { case: "matchingProjects" },
  previewMetadataBackfill: { case: "previewMetadataBackfill" },
  getGraph: { case: "graph (first page to last page)" },
  "getGraph (default first page)": { case: "graph (first page to last page)" },
  "getGraph (with derived)": { gap: "getGraph with derived edges" },
  "getGraph (10-Knowledge project beside 30,000 Knowledge, first page)": { stress: true },
  "getGraph (200 tracked projects, 600 Knowledge citing no Session, first page)": { stress: true },
  "getGraph (200 tracked projects, 600 Knowledge citing no Session, next page)": { stress: true },
  "getGraphPath (500 nodes)": { case: "graph (path search)" },
  "getTimeline (month)": { case: "timeline (window)" },
  "getTimeline (year)": { case: "timeline" },
  "getActivity (year)": { case: "getActivity" },
  "getHotspots (files)": { case: "hotspots (all time)" },
  "getHotspots (directories, month)": { case: "hotspots (directory)" },
  "getFileHistory (3 paths)": { gap: "getFileHistory with three paths at once" },
  "appliesTo glob (star-heavy pattern, 500-char paths)": { stress: true },
  "appliesTo glob (30 x 500-star patterns, 20 x 1,000-char paths, until the match budget runs out)": { stress: true },
  "appliesTo scan (16-star patterns until the match budget runs out)": { stress: true },
  "appliesTo scan (near-miss literal runs, 2,000 rows x 30 x 20 paths)": { stress: true },
  "appliesTo stored entries (2 MB entry, distinct 1,000-char entries)": { stress: true },
  "knowledgeCandidateOverlaps (30 candidates, 500 Knowledge)": { case: "candidates.overlap" },
  "agentReview (500 pending decisions: snapshot, first context page)": { stress: true },
  "agentReview (200 possibly stale Knowledge: snapshot, first context page)": { stress: true },
  "listAgentReviewPending (10 projects, 1,400 pending decisions: counts only)": { case: "agentReview.pending" },
  "listAgentReviewPending (200 possibly stale Knowledge: one trust batch)": { case: "agentReview.pending" },
  "listAgentReviewedKnowledge (200 standing verdicts)": { case: "agentReview.reviewedKnowledge" },
  "searchKnowledge (200 x 30 x 1,000-char appliesTo, 8 near-miss words)": { stress: true },
  "searchKnowledgeCompactForAgent (200 x 30 x 1,000-char appliesTo, page of 100)": {
    case: "searchKnowledgeCompactForAgent",
  },
  "knowledgeToReview (200 candidates, 5,000 later Sessions)": { stress: true },
  "unreportedKnowledge (5,000 reads x 50 Knowledge, one client)": { stress: true },
  "scanAppliesToBreadth (write-time, newest 200 of 5,000 Sessions)": { stress: true },
  "searchKnowledge (staleness over 5,000 Sessions of 20 x 100-char files)": { stress: true },
  "searchKnowledge (staleness, Knowledge newer than 5,000 Sessions, project-wide breadth)": { stress: true },
  "searchKnowledge (staleness, 2,000 Sessions of 50 distinct files, page 20)": { stress: true },
  "searchKnowledge (15-star glob over long paths, decided or stopped at the match ceiling)": { stress: true },
  "summarizeAgentReads (5,000 rows)": { case: "summarizeAgentReads" },
  createBackup: { outside: "a backup file, not a read of the store" },
  "exportTo (whole database)": { outside: "an export of the whole database through the API, not a read of the store" },
  "exportProjectData (all projects)": { gap: "exportProjectData over all projects" },
  "previewProjectDataImport (all projects)": { gap: "previewProjectDataImport over all projects" },
  "importProjectData (all projects, already present)": { write: true },
};

/**
 * The case names of the read-paths baseline, read from its source: the keys of its case tables.
 * @param {string} source
 * @returns {string[]}
 */
export function readPathsNames(source) {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line.startsWith("  const cases = {"));
  const heavy = lines.findIndex((line) => line.startsWith("  const makeHeavyCases"));
  const end = lines.findIndex((line, index) => index > heavy && line === "  });");
  const names = [];
  for (const line of lines.slice(start + 1, end)) {
    const key = /^ {4}(?:"([^"]+)"|([A-Za-z]+)): /.exec(line);
    if (key) names.push(key[1] ?? key[2]);
  }
  return names;
}

/**
 * The set difference of the baseline and the table, both ways: what the table does not cover, and what it names that the
 * baseline no longer has.
 * @param {string[]} names
 * @param {Readonly<Record<string, Coverage>>} [table]
 */
export function coverageDifference(names, table = READ_PATHS_COVERAGE) {
  const known = new Set(Object.keys(table));
  const present = new Set(names);
  return {
    uncovered: names.filter((name) => !known.has(name)),
    stale: [...known].filter((name) => !present.has(name)),
  };
}

/** The evidence still to supply, once per need, with how many baseline cases wait on it. */
export function gapsOf(table = READ_PATHS_COVERAGE) {
  /** @type {Map<string, number>} */
  const needs = new Map();
  for (const entry of Object.values(table)) if ("gap" in entry) needs.set(entry.gap, (needs.get(entry.gap) ?? 0) + 1);
  return [...needs].map(([need, count]) => ({ need, count }));
}
