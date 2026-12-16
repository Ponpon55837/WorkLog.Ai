import { readPathsCalls } from "./calls.mjs";

/**
 * The coverage of the read-paths work baseline by the Equivalence case table: for each case of the baseline (a read
 * behaviour x its parameters x its fixture), the Equivalence case that reads the same behaviour with the same
 * parameters, or the reason it has none. The table is closed by a set difference, not by a list of methods someone
 * remembered: a test reads the baseline's case names from its source and requires
 * names(read-paths) ⊆ keys(table) ∧ keys(table) ⊆ names(read-paths), every `case` to be a case, and every `gap`
 * to say what is missing. O(|names|). A case of the baseline that only differs in the size of its fixture reads the
 * same behaviour, so it is covered by the case that reads it on the tiers; one only a pressure fixture can trigger is
 * `stress`, which the ledger guards (the ruling gives it no endpoint number this round). The table's claims are checked
 * against the code, not trusted: `verifyCoverage` computes the store calls of every baseline case and of every Equivalence
 * case (calls.mjs) and a claim holds only when the structures are equal.
 *
 * - case: the Equivalence case that reads the same behaviour with the same parameters
 * - gap: a behaviour or a parameter the tiers' data cannot show; the need is the evidence still to supply
 * - stress: a pressure fixture of a behaviour some case already reads at a small size (every store call of it is one a case
 *   makes), so only the ledger guards its size; a method no case calls is a gap, never a stress
 * - excluded: a pressure fixture the ruling itself leaves to the ledger (star-heavy globs, 30,000 Knowledge)
 * - write: the case writes, so the read endpoint does not measure it
 * - outside: not a read of the store (runtime files, the API's exports, a backup)
 * @typedef {{ case: string } | { gap: string } | { stress: true } | { excluded: string } | { write: true } | { outside: string }} Coverage
 * @type {Readonly<Record<string, Coverage>>}
 */
export const READ_PATHS_COVERAGE = {
  "getContext (large report source request)": { gap: "a report synthesis request with many pending sources" },
  "report fixed-source context page": { gap: "an open report synthesis request (the tiers' one is completed)" },
  "report Agent context budget": { gap: "an open Agent review request (every request of the tiers is completed)" },
  "report Agent context later page": { gap: "an open Agent review request (every request of the tiers is completed)" },
  "getAttention (suppressed preferences)": { gap: "persisted attention preferences (the suppressed view)" },
  "exportReportPresentation (snapshot and Markdown)": {
    gap: 'the values the baseline passes (;locale="zh-TW",revision=1,summaryId=?) are not literals in the case "exportReportPresentation", the fixture decides them',
  },
  "getReportPresentation (version and source gate)": { case: "report.presentationHistory" },
  "getRelatedWork (file overlap)": { case: "relatedWork" },
  "getAttention (mixed sources)": {
    gap: 'the values the baseline passes (;page=1,pageSize=20) are not literals in the case "attention", the fixture decides them',
  },
  "getAttention (600 Knowledge with appliesTo × 5,000 Sessions, cache miss after a write)": {
    gap: "getAttention scoped to a project and one kind (knowledge)",
  },
  "getSessionDetail (200 architecture nodes)": { stress: true },
  "getSessionDetailForAgent (full + revision, 200 nodes)": { case: "getSessionDetailForAgent (full)" },
  "getSessionDetailForAgent (unchanged knownRevision, 200 nodes)": {
    case: "getSessionDetailForAgent (unchanged revision)",
  },
  "getSessionProjection (completion, 200 nodes omitted)": { case: "getSessionDetailForAgent (completion)" },
  "getSessionProjection (handoff, 200 nodes omitted)": { case: "getSessionDetailForAgent (handoff)" },
  "getSessionProjection (selected native source)": { gap: "a Session with a native source to select (select: [...])" },
  "listSessionsPage (default)": {
    gap: "listSessionsPage with only a page and a page size (no trackedOnly, no project)",
  },
  "listSessionsPage (page 50)": {
    gap: "listSessionsPage with only a page and a page size (no trackedOnly, no project)",
  },
  "listSessionsPage (date range)": { gap: "a date-range filter without a project" },
  "listSessionsPage (project + range)": { gap: "a project plus date-range filter" },
  "listSessionsPage (query)": {
    gap: 'the values the baseline passes (;page=1,pageSize=20,query="graph") are not literals in the case "sessions.list (query)", the fixture decides them',
  },
  "listSessionsPage (query, no match)": { gap: "a query with no match (an empty answer on both sides proves nothing)" },
  "listSessionDigests (page 100 + pending items)": { case: "sessions.digests (page 100 + pending items)" },
  "listSessionsForAgent (commitSha prefix)": { gap: "a commitSha prefix filter" },
  getDashboardSummary: { case: "dashboard.summary" },
  "getReport week": {
    gap: 'the values the baseline passes (;date="2026-03-11",period="week") are not literals in the case "report (week)", the fixture decides them',
  },
  "getReport (in-progress verification)": { gap: "a project-filtered week report with an in-progress verification" },
  "getReport month": {
    gap: 'the values the baseline passes (;date="2026-03-11",period="month") are not literals in the case "report (month)", the fixture decides them',
  },
  "getReport year": {
    gap: 'the values the baseline passes (;date="2026-03-11",period="year") are not literals in the case "report", the fixture decides them',
  },
  getContext: { gap: "getContext with no arguments" },
  "metadata follow-up counts": { case: "countMetadataBackfillFollowUps" },
  "first read after 5,000 dirty documents": {
    gap: 'the values the baseline passes ("zzqxnomatchterm";) are not literals in the case "search (first read after a dirty document)", the fixture decides them',
  },
  "requestKnowledgeCandidates selection": { write: true },
  "getContext with knowledge backlog (cold token)": { gap: "a Knowledge backlog token, cold" },
  "getContext with knowledge backlog (warm token)": { gap: "a Knowledge backlog token, warm" },
  "getContext (project with pages)": { gap: "getContext on a project with Knowledge pages" },
  "getContext (related pending items)": { gap: "getContext with related pending items" },
  "getContext (paths, appliesTo-matched Knowledge)": { gap: "getContext with a task and paths together" },
  "getContext (task only, no inference)": {
    gap: "getContext with the task-path inference off (a private flag only the baseline flips)",
  },
  "getContext (task only, inferred-path Knowledge)": {
    gap: "getContext with a task whose inferred paths match Knowledge",
  },
  "weighted appliesTo scan (2,000 Knowledge x 10 globs, 100 files)": {
    gap: "the weighted appliesTo scan reached through a store call (the baseline calls none, so no case can be matched to it)",
  },
  "finalizeSession (related pending reminder)": { write: true },
  "finalizeSession (changed files, Knowledge review)": { write: true },
  "listKnowledgePages (staleness)": { case: "knowledgePages.list" },
  "finalizeSession (knowledge page reminder)": { write: true },
  "MCP guarded finalize (schema check)": { write: true },
  "getMcpRuntimeStatus (cached identity)": { outside: "runtime lease files, not the store" },
  "getMcpRuntimeStatus (286 expired leases)": { outside: "runtime lease files, not the store" },
  "registerMcpProcess (286 expired leases)": { outside: "runtime lease files, not the store" },
  "getKnowledgePageContext (review)": {
    gap: 'the values the baseline passes (;projectRoot=?,slug="pitfalls") are not literals in the case "getKnowledgePageContext", the fixture decides them',
  },
  "getKnowledgePageContext (review-only)": {
    gap: 'the values the baseline passes (;projectRoot=?,reviewOnly=true,slug="pitfalls") are not literals in the case "getKnowledgePageContext (review only)", the fixture decides them',
  },
  "getKnowledgePageContext (not_found diagnostics)": { gap: "a page slug that does not exist (not_found diagnostics)" },
  "getKnowledgePageContext (review, cursor near newest)": { gap: "a review cursor near the newest entry" },
  "listSessionDecisions (pending)": { case: "listSessionDecisions (pending)" },
  "listOutstandingItems (pending)": {
    gap: 'the values the baseline passes (;page=1,pageSize=20,projectId=?,status="pending") are not literals in the case "outstanding.list", the fixture decides them',
  },
  "listOutstandingItems (source date range)": { gap: "an outstanding-item source date range" },
  "listOutstandingCleanupRequests (page 5)": { gap: "an outstanding cleanup request" },
  "getOutstandingCleanupContext (first page)": { gap: "an outstanding cleanup request" },
  "listOutstandingCleanupProposals (page 100)": { gap: "an outstanding cleanup request with proposals" },
  search: {
    gap: 'the values the baseline passes ("renderer";) are not literals in the case "search", the fixture decides them',
  },
  "recall (month range)": { gap: "recall with a month range" },
  "recall (synonym expansion)": { gap: "recall that expands synonyms" },
  "recall (20 Knowledge hits with staleness)": {
    gap: 'the values the baseline passes (;limit=30,projectRoot=?,q="synthetic knowledge staleness") are not literals in the case "recall", the fixture decides them',
  },
  "recall (paths, appliesTo)": { case: "knowledge.appliesTo (recall)" },
  "recall evaluator (snapshot + MCP recall/context)": {
    gap: "the recall evaluator's snapshot and MCP recall/context reads",
  },
  "searchKnowledge (staleness)": { gap: "searchKnowledge scoped by project root and limit" },
  "searchKnowledgeForAgent (relaxed fallback)": {
    gap: "a Knowledge query the strict search misses (the relaxed fallback)",
  },
  "matchingProjects (unregistered subfolder)": { case: "matchingProjects" },
  previewMetadataBackfill: { case: "previewMetadataBackfill" },
  getGraph: { gap: "getGraph({}) over every project" },
  "getGraph (default first page)": { gap: "getGraph({}) over every project" },
  "getGraph (with derived)": { gap: "getGraph with derived edges" },
  "getGraph (10-Knowledge project beside 30,000 Knowledge, first page)": {
    excluded: "30,000 Knowledge: the ruling leaves it to the ledger",
  },
  "getGraph (200 tracked projects, 600 Knowledge citing no Session, first page)": {
    gap: "getGraph over every tracked project with a page size",
  },
  "getGraph (200 tracked projects, 600 Knowledge citing no Session, next page)": {
    gap: "getGraph over every tracked project, next page by cursor",
  },
  "getGraphPath (500 nodes)": { case: "graph (path search)" },
  "getTimeline (month)": { gap: "getTimeline with the default limit (the cases pass limit 2,000)" },
  "getTimeline (year)": { gap: "getTimeline with the default limit (the cases pass limit 2,000)" },
  "getActivity (year)": {
    gap: 'the values the baseline passes (;from="2025-10-01",to="2026-09-30") are not literals in the case "getActivity", the fixture decides them',
  },
  "getHotspots (files)": { case: "hotspots (all time)" },
  "getHotspots (directories, month)": {
    gap: 'the values the baseline passes (;from="2026-03-01",groupBy="directory",limit=20,to="2026-03-31") are not literals in the case "hotspots (directory)", the fixture decides them',
  },
  "getFileHistory (3 paths)": { gap: "getFileHistory with three paths at once" },
  "appliesTo glob (star-heavy pattern, 500-char paths)": {
    excluded: "star-heavy globs: the ruling leaves them to the ledger",
  },
  "appliesTo glob (30 x 500-star patterns, 20 x 1,000-char paths, until the match budget runs out)": {
    excluded: "star-heavy globs: the ruling leaves them to the ledger",
  },
  "appliesTo scan (16-star patterns until the match budget runs out)": {
    excluded: "star-heavy globs: the ruling leaves them to the ledger",
  },
  "appliesTo scan (near-miss literal runs, 2,000 rows x 30 x 20 paths)": {
    gap: "a minimal fixture that triggers the near-miss literal scan through a store call",
  },
  "appliesTo stored entries (2 MB entry, distinct 1,000-char entries)": {
    gap: "a minimal fixture that triggers the stored appliesTo entries through a store call",
  },
  "knowledgeCandidateOverlaps (30 candidates, 500 Knowledge)": {
    gap: "the candidate overlap scan (the Equivalence case writes, so the endpoint does not measure it)",
  },
  "agentReview (500 pending decisions: snapshot, first context page)": {
    gap: "getAgentReviewContext, the first context page of a request",
  },
  "agentReview (200 possibly stale Knowledge: snapshot, first context page)": {
    gap: "getAgentReviewContext, the first context page of a request",
  },
  "listAgentReviewPending (10 projects, 1,400 pending decisions: counts only)": { case: "agentReview.pending" },
  "listAgentReviewPending (200 possibly stale Knowledge: one trust batch)": { case: "agentReview.pending" },
  "listAgentReviewedKnowledge (200 standing verdicts)": { gap: "listAgentReviewedKnowledge scoped by project root" },
  "searchKnowledge (200 x 30 x 1,000-char appliesTo, 8 near-miss words)": {
    gap: "searchKnowledge by project root and query",
  },
  "searchKnowledgeCompactForAgent (200 x 30 x 1,000-char appliesTo, page of 100)": {
    gap: 'the values the baseline passes (;limit=100,projectRoot=?) are not literals in the case "searchKnowledgeCompactForAgent", the fixture decides them',
  },
  "knowledgeToReview (200 candidates, 5,000 later Sessions)": {
    gap: "an internal function (knowledgeToReview) that no store call of a case reaches",
  },
  "unreportedKnowledge (5,000 reads x 50 Knowledge, one client)": {
    gap: "an internal function (unreportedKnowledge) that no store call of a case reaches",
  },
  "scanAppliesToBreadth (write-time, newest 200 of 5,000 Sessions)": {
    gap: "an internal function (scanAppliesToBreadth) that no store call of a case reaches",
  },
  "searchKnowledge (staleness over 5,000 Sessions of 20 x 100-char files)": {
    gap: "searchKnowledge by kind and project root",
  },
  "searchKnowledge (staleness, Knowledge newer than 5,000 Sessions, project-wide breadth)": {
    gap: "searchKnowledge by project root and a query",
  },
  "searchKnowledge (staleness, 2,000 Sessions of 50 distinct files, page 20)": {
    gap: "searchKnowledge by project root and page size",
  },
  "searchKnowledge (15-star glob over long paths, decided or stopped at the match ceiling)": {
    excluded: "star-heavy globs: the ruling leaves them to the ledger",
  },
  "summarizeAgentReads (5,000 rows)": { case: "summarizeAgentReads" },
  createBackup: { outside: "a backup file, not a read of the store" },
  "exportTo (whole database)": { outside: "an export of the whole database through the API, not a read of the store" },
  "exportProjectData (all projects)": { gap: "exportProjectData over all projects" },
  "previewProjectDataImport (all projects)": { gap: "previewProjectDataImport over all projects" },
  "importProjectData (all projects, already present)": { write: true },
};

/**
 * The case names of the read-paths baseline, read from the syntax tree of its source: the properties of its case tables,
 * whatever the layout of the file.
 * @param {string} source
 * @returns {string[]}
 */
export function readPathsNames(source) {
  return [...readPathsCalls(source).keys()];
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

/**
 * The claims of the table that the code does not bear out. For each baseline case the store calls it makes (method,
 * positional arguments, parameter names: pagination model and scope included) are read from the sources, and:
 * - `case`: every call of the baseline case is a call of that Equivalence case, or the claim is false;
 * - `stress`: it makes store calls, and every one is made by some case (else the method has no endpoint number at all);
 * - `outside`: it makes no store call.
 * Each problem is evidence still to supply, not a pass.
 * @param {{ table?: Readonly<Record<string, Coverage>>, baseline: Map<string, Set<string>>, cases: Map<string, Set<string>> }} input
 * @returns {Array<{ name: string, problem: string }>}
 */
export function verifyCoverage({ table = READ_PATHS_COVERAGE, baseline, cases }) {
  const made = new Set([...cases.values()].flatMap((calls) => [...calls]));
  /** @type {Array<{ name: string, problem: string }>} */
  const problems = [];
  for (const [name, entry] of Object.entries(table)) {
    const calls = [...(baseline.get(name) ?? [])];
    if ("case" in entry) {
      const covered = cases.get(entry.case);
      const missing = calls.filter((call) => !covered?.has(call));
      if (!covered) problems.push({ name, problem: `names the case "${entry.case}", which does not exist` });
      else if (calls.length === 0) problems.push({ name, problem: "makes no store call to compare with the case" });
      else if (missing.length > 0)
        problems.push({ name, problem: `calls ${missing.join(", ")}, which "${entry.case}" does not` });
    } else if ("stress" in entry) {
      const unread = calls.filter((call) => !made.has(call));
      if (calls.length === 0) problems.push({ name, problem: "makes no store call, so no case can trigger it" });
      else if (unread.length > 0) problems.push({ name, problem: `calls ${unread.join(", ")}, which no case does` });
    } else if ("outside" in entry && calls.length > 0) {
      problems.push({ name, problem: `is outside the store but calls ${calls.join(", ")}` });
    }
  }
  return problems;
}

/** The pressure fixtures the ruling leaves to the ledger, once per reason, with how many baseline cases each holds. */
export function excludedOf(table = READ_PATHS_COVERAGE) {
  /** @type {Map<string, number>} */
  const reasons = new Map();
  for (const entry of Object.values(table))
    if ("excluded" in entry) reasons.set(entry.excluded, (reasons.get(entry.excluded) ?? 0) + 1);
  return [...reasons].map(([reason, count]) => ({ reason, count }));
}
