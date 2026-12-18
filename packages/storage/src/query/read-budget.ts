import { throughIndex } from "../database-schema.js";
import type { ReadProbeTotals } from "./read-probe.js";

export interface ReadBudget {
  readonly rowsPerItem: number;
  readonly rowsFixed: number;
  /** Rows per merged partition: the one head row a lazy merge reads from each partition it does not take a row from. */
  readonly rowsPerPartition?: number;
  readonly bytesPerItem: number;
  readonly bytesFixed: number;
  /**
   * A page-number list's exact total: the statement, by its SQL, whose `COUNT(*)` is the list's `pageInfo.total`. Its
   * aggregated rows grow with the matches until Phase 3 replaces it with a counter, and the scale bench's `aggregated`
   * gate measures them; the budget holds the page and every other count the path runs (`budgetRows`).
   */
  readonly exactTotal?: RegExp;
}

/** Page-linear read limits. A key is the path name used by tests, benches and docs/testing.md; limits are the S-tier scale bench measurement (packages/storage/bench/scale.bench.mjs) times 1.5, rounded up. */
export const READ_BUDGETS = {
  // Sessions list pages without a budget read the name of each project they show in one statement a page, d rows (d <=
  // its items): a Session row and a name row for each item at most, the 2 of `rowsPerItem`. For one project it is its
  // name row (the project read of a tracked scope, or the page's name statement), one partition. The budgeted lists (work_list_sessions,
  // work_get_report) are not among these paths: their rows follow the rows weighed, not the items returned (at most
  // 2L + 1 a page for a list read in key order, `takePage`), which session-list-names.test.ts holds and no per-item
  // budget can. Measured at 40 and 400 Sessions of history: one project's page reads 12 rows for ten items (the project,
  // the look-ahead row), so its fixed part and its partition are an upper bound the fixture does not reach; the three
  // cross-project cursor paths read 0 rows there (no Session of the fixture matches their filter). The voided and
  // one-Agent paths read in key order, so their per-item 2 is the statement's shape; the commit path sorts the matches
  // left after the cursor before its page (N_i, the rows of its list statement, for page i: 600 for the first page of ten
  // at 600 matches, then 590, 580, ...; a walk sums Σ N_i ≈ M²/(2k); the name statement adds d rows a page (d the
  // projects of the page) and the one identity read of a walk 1: 600 + d + 1 rows in all for that first page, 602 for
  // one project), so this budget does not hold for it and the
  // fixture, with no match, cannot show that (card G-commit). The page-number lists (this one, outstanding.list,
  // agentReads.list) name their exact total's statement.
  "sessions.list": {
    rowsPerItem: 1,
    rowsPerPartition: 1,
    rowsFixed: 12,
    bytesPerItem: 3500,
    bytesFixed: 500,
    exactTotal: /^SELECT COUNT\(\*\) AS count FROM sessions s\b/,
  },
  "sessions.cursor": { rowsPerItem: 1, rowsPerPartition: 1, rowsFixed: 12, bytesPerItem: 3500, bytesFixed: 500 },
  "sessions.cursor (all projects, voided only)": { rowsPerItem: 2, rowsFixed: 12, bytesPerItem: 3500, bytesFixed: 500 },
  "sessions.cursor (all projects, one Agent)": { rowsPerItem: 2, rowsFixed: 12, bytesPerItem: 3500, bytesFixed: 500 },
  "sessions.cursor (all projects, commit)": { rowsPerItem: 2, rowsFixed: 12, bytesPerItem: 3500, bytesFixed: 500 },
  // An Agent's compact Knowledge page with q (keyset by updated_at, walk_seq; the words are checked per row as it is read).
  // Measured at 40 and 400 Sessions of history on the read-budget fixture: 14 rows and 2,169 / 2,186 bytes for ten items,
  // the same at both sizes. Per item its compact row and the look-ahead row (about 156 bytes); fixed: the two project-row
  // reads of the scope check and the 32-byte database id (about 470 bytes). Times 1.5.
  "knowledge.search.compact": { rowsPerItem: 1, rowsFixed: 6, bytesPerItem: 240, bytesFixed: 760 },
  // Per item one 36-byte id. Fixed: the two project-row reads of the scope check (about 121 bytes plus the root path
  // each; the test fixture pins the root at 96 characters), the 32-byte database id and the look-ahead id. Times 1.5.
  "outstanding.ids": { rowsPerItem: 1, rowsFixed: 12, bytesPerItem: 54, bytesFixed: 760 },
  "outstanding.list": {
    rowsPerItem: 1,
    rowsFixed: 15,
    bytesPerItem: 400,
    bytesFixed: 500,
    exactTotal: /^SELECT COUNT\(\*\) AS count FROM outstanding_items i\b/,
  },
  // A later page of one project's items' walk, cut by its answer budget (the fixture's budget holds ten items while
  // `limit` stays at the walk's largest): per item its row (the Session title, completion time and project name are
  // read by key inside it); per partition (project) at most one head row the merge did not take. Fixed: the scope
  // check, the database id and the look-ahead row; no exact total (first page only). Measured 13 rows and 2,866 bytes
  // for 10 items at 40 Sessions, 14 rows and 3,106 bytes at 400; times 1.5 on the fixed part. The bytes per item follow
  // the text: on the advisor's probe shape (80 to 320 characters, one item in 40 at 4,000) a page cut by the 24,000
  // character answer read 19,118 bytes for 30 items (637 per item); times 1.5 (`outstanding-walk.test.ts`).
  "outstanding.walk": { rowsPerItem: 1, rowsPerPartition: 1, rowsFixed: 6, bytesPerItem: 960, bytesFixed: 800 },
  // A later page of one project's cleanup requests, by cursor: per item its row (the project name and the two counts
  // are read by key inside it). Fixed: the scope check, the database id and the look-ahead row; no total. Measured
  // with 36-character IDs at 40 and 400 requests: 9 rows and 1,296 bytes for 5 items, 24 rows and 3,651 bytes for 20
  // (157 bytes per item, 511 fixed); times 1.5 (`cleanup-request-cursor.test.ts`).
  "cleanup.requests": { rowsPerItem: 1, rowsPerPartition: 1, rowsFixed: 6, bytesPerItem: 240, bytesFixed: 800 },
  // A later page of one project's report synthesis or metadata backfill requests, by cursor (#699 card 4). Closed form,
  // not measured: every column the page reads has a bound the write paths keep, since a request carries the count of
  // its source Sessions (json_array_length), never their list. Bytes are UTF-8 (at most 3 per UTF-16 unit) and 8 per
  // integer, as the read probe counts them.
  // - Rows: per item its row; fixed, one head row per status partition (5, the look-ahead among them), the data
  //   version check, the scope check's three project rows (by id twice, by root once) and the database id. Stale
  //   recovery reads the processing requests, none on a page read by these paths.
  // - Bytes of a synthesis row, R = 1,704: id 36, idempotency key 300 characters (900), scope type 7, project id 36,
  //   period 7, range ends 20, time zone 64, calendar key 67 ("c1:" and a SHA-256), status 10, three times 72, failure
  //   reason 109 (the longest the service writes), the count and walk_seq 16, project name 120 characters (360).
  // - Bytes of a backfill row, R = 1,543: the same without period, range, zone and calendar; failure reason 106.
  // - Fixed bytes: 5 head rows (5R), three project rows of at most 3,980 bytes (id 36, name 360, root path 1,000
  //   characters (3,000), status 12, three times 72, repository URL 500), the version check 16 and the database id 32.
  // An imported row is checked for type, not length, so a file can hold longer text than these bounds.
  "synthesis.requests": { rowsPerItem: 1, rowsFixed: 10, bytesPerItem: 1704, bytesFixed: 5 * 1704 + 3 * 3980 + 48 },
  "backfill.requests": { rowsPerItem: 1, rowsFixed: 10, bytesPerItem: 1543, bytesFixed: 5 * 1543 + 3 * 3980 + 48 },
  "agentReads.list": {
    rowsPerItem: 1,
    rowsFixed: 12,
    bytesPerItem: 200,
    bytesFixed: 500,
    exactTotal: /^SELECT COUNT\(\*\) AS count FROM agent_read_audit a\b/,
  },
  // Per item a revision, its time and its actor. Fixed: the report row and its source check, the database id and the
  // look-ahead row. Measured 15 rows and 1,088 bytes for 10 items at 40 and 400 revisions; times 1.5.
  "report.presentationHistory": { rowsPerItem: 1, rowsFixed: 8, bytesPerItem: 60, bytesFixed: 1100 },
  // Items are audit and feedback rows together (a page of each). An audit row holds two Knowledge snapshots, a feedback
  // row only ids; the fixed part is the Knowledge row, the scope check, the database id and the two look-ahead rows.
  // Measured 27 rows and 10,848 bytes for 10 + 10 items at 40 and 400 rows of history; times 1.5.
  "knowledge.history": { rowsPerItem: 1, rowsFixed: 11, bytesPerItem: 750, bytesFixed: 1500 },
  // A later page of one project's pending list: per item a candidate row. Fixed: the database id, the tracked check and
  // the look-ahead row (a cursor call answers with its list alone: the exact total, the open requests and the backlog
  // come with the first page). Measured 13 rows and 2,339 bytes for 10 items at 40 and 400 candidates (15 rows with the
  // total and the open requests on every page).
  "candidates.list": { rowsPerItem: 1, rowsFixed: 13, bytesPerItem: 300, bytesFixed: 600 },
  // A later page of one project's standing Agent verdicts: per item the verdict row and its Knowledge row. Fixed: the
  // scope check, the database id, the trust counts and the look-ahead rows (the exact total comes with the first page).
  // Measured 24 rows and 4,212 bytes for 10 items at 40 and 400 Sessions of history. (The fixture's Knowledge has no
  // appliesTo, so the staleness read of later Sessions, a window of its own, is not part of this path.)
  "agentReview.reviewedKnowledge": { rowsPerItem: 2, rowsFixed: 18, bytesPerItem: 500, bytesFixed: 1400 },
  // A later page of every tracked project's pending candidates (the fixture's five). Per item a candidate row; per
  // partition (project) its head row and its tracked-project row. Fixed: the database id and the look-ahead row.
  // Measured 21 rows and 3,230 bytes for 10 items and 5 projects at 40 and 400 candidates (27 with an exact total per
  // page, 63 with a page per project before the lazy merge); times 1.5 on the fixed part.
  "candidates.list (all projects)": {
    rowsPerItem: 1,
    rowsPerPartition: 2,
    rowsFixed: 4,
    bytesPerItem: 300,
    bytesFixed: 2000,
  },
  // A later page of every tracked project's standing Agent verdicts: per item the verdict row and its Knowledge row; per
  // partition its head row and its tracked-project row. Measured 32 rows and 4,931 bytes for 10 items and 5 projects
  // (37 with an exact total per page, 73 with a page per project); times 1.5 on the fixed part.
  "agentReview.reviewedKnowledge (all projects)": {
    rowsPerItem: 2,
    rowsPerPartition: 2,
    rowsFixed: 4,
    bytesPerItem: 500,
    bytesFixed: 2500,
  },
  // A later page of the timeline stream of every tracked project: per item a stream or link row and at most one link
  // candidate (the page's meter is its limit); per partition (four sources per project) at most one head row; fixed
  // the project list, the database id, the cursor's Session, the look-ahead rows and, as the candidates come from one
  // anchored read of four ranges, at most one head row in each of the three ranges past the last decided candidate.
  // Measured 22 rows and 3,374 bytes for 10 items and 20 partitions at 40 and 400 Sessions with no links, before and
  // after the anchored read (57 rows with a page per partition); the three heads fit the fixed part. Each anchor list
  // adds three executions that return no rows (create the connection's table if absent, clear it, fill it): 31 -> 37
  // executions on this cursor page, which reads two lists.
  // `timeline-links.test.ts` measures the candidates at degree 10 and 1,000.
  timeline: { rowsPerItem: 2, rowsPerPartition: 1, rowsFixed: 8, bytesPerItem: 150, bytesFixed: 2400 },
  // A later page of one project's graph walk, inside its Sessions: per item (Session) its key row and its body row, and
  // one row per Knowledge, Evidence and link candidate it has (the fixture's Sessions have none: `graph-walk.test.ts`
  // measures those). Fixed: the project and scope checks, the database id, the cursor's Session and the look-ahead
  // key. Measured 2n + 5 rows and about 211n + 780 bytes for n = 5, 10, 20 at 40 and 400 Sessions; times 1.5.
  "graph.page": { rowsPerItem: 2, rowsFixed: 8, bytesPerItem: 320, bytesFixed: 1200 },
  // The same page of every tracked project's walk: per partition (project) at most one head key row. Measured 2n + 11
  // rows and about 181n + 1,650 bytes for n = 5, 10, 20 and five projects; times 1.5.
  "graph.page (all projects)": {
    rowsPerItem: 2,
    rowsPerPartition: 1,
    rowsFixed: 9,
    bytesPerItem: 320,
    bytesFixed: 2500,
  },
  // A first page of one Knowledge page's version summaries, read from the version list's covering index: no page
  // record, so no freshness derivation and no Session row. Per item one index entry (about 78 bytes). Fixed: the page's
  // project and version, the two project-row reads of the scope check, the database id and the look-ahead row; no
  // version count (the delete confirmation reads it on its own). Measured 15 rows and 1,368 bytes for 10 items at 40
  // Sessions and 20 versions, 15 rows and 1,379 bytes at 400 Sessions and 200 versions; times 1.5. A version's sections
  // never count here.
  "knowledgePage.versions": { rowsPerItem: 1, rowsFixed: 8, bytesPerItem: 120, bytesFixed: 900 },
  // One version by ID. Items are the Sessions it cites (id and title each). Fixed: the page's project and version, the
  // two project-row reads of the scope check, the version row with its sections (so the fixed bytes follow the size of
  // that one version) and the ID of the version before it, one index entry. Measured 6 rows and 811 bytes for one cited
  // Session at 40 Sessions, 6 rows and 814 bytes at 400; times 1.5.
  "knowledgePage.version": { rowsPerItem: 1, rowsFixed: 8, bytesPerItem: 80, bytesFixed: 1250 },
  "session.detail": { rowsPerItem: 1, rowsFixed: 19, bytesPerItem: 4900, bytesFixed: 500 },
} as const satisfies Record<string, ReadBudget>;

export type ReadPathName = keyof typeof READ_BUDGETS;

export interface ReadBudgetViolation {
  rows?: { used: number; allowed: number };
  bytes?: { used: number; allowed: number };
}

/**
 * @internal test-only. The rows a budget holds a path to: the rows it returned or sorted past, and the rows every
 * `COUNT(*)` it ran aggregated, but for its exact total (`ReadBudget.exactTotal`). The total is taken out only when one
 * statement matches it and ran once; none, two, or a total read twice take nothing out, so the budget fails closed.
 */
export function budgetRows(
  name: ReadPathName,
  totals: Pick<ReadProbeTotals, "rows" | "aggregatedRows" | "bySql">,
): number {
  const pattern = (READ_BUDGETS[name] as ReadBudget).exactTotal;
  const matched = pattern ? [...totals.bySql].filter(([sql]) => pattern.test(sql)) : [];
  const total = matched.length === 1 && matched[0]![1].executions === 1 ? matched[0]![1].aggregatedRows : 0;
  return totals.rows + totals.aggregatedRows - total;
}

/** @internal test-only */
export function budgetViolation(
  name: ReadPathName,
  items: number,
  totals: Pick<ReadProbeTotals, "rows" | "bytes">,
  partitions = 1,
): ReadBudgetViolation | undefined {
  const budget: ReadBudget = READ_BUDGETS[name];
  const allowedRows = items * budget.rowsPerItem + budget.rowsFixed + partitions * (budget.rowsPerPartition ?? 0);
  const allowedBytes = items * budget.bytesPerItem + budget.bytesFixed;
  const violation: ReadBudgetViolation = {};
  if (totals.rows > allowedRows) violation.rows = { used: totals.rows, allowed: allowedRows };
  if (totals.bytes > allowedBytes) violation.bytes = { used: totals.bytes, allowed: allowedBytes };
  return violation.rows || violation.bytes ? violation : undefined;
}

/**
 * Plan steps no index bounds (the read probe's `unbounded`) that a budget path may run, each with why its work stays
 * bounded or which phase removes it. Any other such step on a budget path fails the read-budget test, and an entry no
 * path uses fails it too.
 *
 * @internal test-only
 */
export const UNBOUNDED_PLAN_ALLOWANCES: ReadonlyArray<{ step: RegExp; sql: RegExp; reason: string }> = [
  {
    step: /^USE TEMP B-TREE FOR ORDER BY$/,
    sql: new RegExp(
      `FROM \\(SELECT c\\.id FROM ${throughIndex("idx_sessions_commit_sha", "c")} WHERE c\\.commit_sha >= \\? AND c\\.commit_sha < \\?`,
    ),
    reason:
      "The Sessions of one commit prefix, sought through idx_sessions_commit_sha, are sorted before the LIMIT; bounded by the Sessions that share the prefix, which the probe counts (`sortedRows`) against the budget.",
  },
  {
    step: /^USE TEMP B-TREE FOR ORDER BY$/,
    sql: /^SELECT id, title FROM sessions\s+WHERE id IN \(SELECT value FROM json_each\(\?\)\) AND voided_at IS NULL ORDER BY completed_at DESC$/,
    reason:
      "The Sessions one Knowledge page version cites, each sought by its primary key, are sorted by time; bounded by that version's citations (the read's items, at most the section limit times the per-section source limit).",
  },
  {
    step: /^USE TEMP B-TREE FOR GROUP BY$/,
    sql: new RegExp(
      `FROM json_each\\(\\?\\) ids CROSS JOIN ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "f")} ON`,
    ),
    reason:
      "The trust counts of the listed Knowledge: each ID's live feedback, a range of idx_knowledge_feedback_knowledge_occurred_walk sought from the ID list, is grouped by ID; bounded by those IDs' feedback, which any plan reads. The list drives the read so that no statistics can turn it into a scan of all feedback (as `IN (...)` did with statistics of different ages).",
  },
];
