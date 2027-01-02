import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type {
  AdjacentSessionsResult,
  AnswerBudget,
  PageInfo,
  SessionCursorListResult,
  SessionListFrame,
  SessionListResult,
  SessionVoidedFilter,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { REPORT_SOURCES_PAGE_LIMIT } from "@work-intelligence/schema";
import {
  KEYSET_CURSOR_SHAPES,
  type Completeness,
  type PolicyStatus,
  parseListSearchTerms,
  type CalendarRange,
  type ClosedCalendarRange,
} from "@work-intelligence/core";
import { SESSION_SEARCH_ROW_BYTES, runListSearchScan, widestOverBoundWarning } from "./list-search-scan.js";
import { searchedPageFields, type SearchCount } from "./list-search-page.js";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";
import { instantClauses, intersectInstants, rangeFilterValue } from "./query/calendar-range.js";
import { readConnectionDatabaseId } from "./data-revision-cache.js";
import {
  keyBoundsSql,
  keysetFilterOf,
  keysetScope,
  readKeysetCursor,
  resumeCursor,
  runKeyset,
  runKeysetRows,
  type KeysetRequest,
  type KeysetFilter,
  type KeysetQuery,
  type KeysetSpec,
} from "./query/keyset.js";
import { refusal } from "./policy-helper.js";
import type { SessionTextMatches, SessionTextQuery, TextIndexState } from "./session-text-matches.js";
import { withWords, type SearchedText, type SessionConditions } from "./session-text-predicate.js";
import { indexedTextMatches, sessionTextMatches, textIndexState, unreadableTextCount } from "./session-text-search.js";
import { readFinalizeCell, type StoredCall } from "./finalize-log-entry.js";
import { sessionRevision } from "./session-text-writes.js";
import {
  byIdList,
  idListJson,
  perProject,
  perTrackedProject,
  PROJECT_COLUMN_SQL,
  PROJECT_NAME_SQL,
  SESSION_BY_KEY,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";
import { SESSION_PATHS } from "./projector/session-paths.js";
import { unsettledIds } from "./projector/projector.js";
import { distinctAgentClients } from "./query/loose-index-scan.js";
import { OPEN_ITEMS_KEY_SQL, openItemsCondition } from "./query/open-items.js";
import { SESSIONS_BY_COMPLETED, type SessionKeyRow } from "./query/keyset-specs.js";
import {
  SESSION_LIVE_KEY_SQL,
  sessionsInOrder,
  projectIdsOf,
  testedInOrder,
  newestTested,
  type SessionKeys,
  type SessionOrderRequest,
} from "./query/session-order.js";
import type { SpanningRead } from "./query/spanning-sessions.js";
import { SESSION_VERIFICATION_SQL } from "./query/validity.js";
import { rowNotInProgressSql, sessionNotInProgressSql } from "./query/session-index-sql.js";
import { storedCallerNames } from "./secret-redaction.js";
import { readVerification, withoutWord } from "./stored-json.js";
import type { StoredVerificationState } from "./session-verification.js";

type RequestSourceRow = SessionRow & { position: number };

/**
 * A report synthesis request's saved sources, by position in the saved list: fixed at the request's creation, so a
 * source that stays eligible is listed exactly once. The largest page is the Agent's (L, `REPORT_SOURCES_PAGE_LIMIT`).
 */
const REPORT_REQUEST_SOURCES: KeysetSpec<RequestSourceRow> = {
  ...KEYSET_CURSOR_SHAPES.reportRequestSources,
  class: "walk",
  columns: [{ sql: "position", direction: "asc", kind: "integer", read: (row) => row.position }],
  defaultLimit: 24,
  maxLimit: REPORT_SOURCES_PAGE_LIMIT,
};

export type SessionRow = {
  id: string;
  /** The local write stamp (migration 67); present where the row was read with `s.*`. */
  change_seq?: number;
  project_id: string;
  project_name: string | null;
  external_session_id: string | null;
  idempotency_key: string;
  title: string;
  summary: string;
  work_summary_json: string | null;
  status: "finalized";
  execution_status: "completed";
  completed_at: string;
  created_at: string;
  commit_sha: string | null;
  git_branch: string | null;
  /** Where `commit_sha` and `git_branch` were observed (migration 68): NULL, `main` or `linked:<name>`. */
  checkout?: string | null;
  changed_files_json: string;
  changed_files_confirmed?: number;
  redaction_count?: number;
  changed_files_provenance_json: string;
  changed_file_changes_json: string | null;
  verification_json: string | null;
  voided_at: string | null;
  void_reason: string | null;
  started_at?: string | null;
  updated_at?: string | null;
  agent_client?: string | null;
  agent_model?: string | null;
};

/** The Session columns a row maps (`SessionRow`), named so that a column added later does not widen any read of a Session. */
const SESSION_COLUMNS = [
  "id",
  "project_id",
  "external_session_id",
  "idempotency_key",
  "title",
  "summary",
  "work_summary_json",
  "status",
  "execution_status",
  "completed_at",
  "created_at",
  "commit_sha",
  "git_branch",
  "checkout",
  "changed_files_json",
  "changed_files_provenance_json",
  "changed_file_changes_json",
  "verification_json",
  "voided_at",
  "void_reason",
  "started_at",
  "updated_at",
  "changed_files_confirmed",
  "redaction_count",
  "agent_client",
  "agent_model",
] as const satisfies readonly (keyof SessionRow)[];

/**
 * The select list of a Session read (`SessionRow` less the project's name): the columns the mapper uses, plus the
 * reader's own key where it pages by one (`sessionColumns("s", ["walk_seq"])`). Every read of Sessions names its
 * columns, so none of them carries a column it does not use.
 */
export function sessionColumns(alias: string, key: readonly string[] = []): string {
  return [...SESSION_COLUMNS, ...key].map((column) => `${alias}.${column}`).join(", ");
}

/** The columns of a list row by cursor: the mapper's and the unique tail of the list key. */
const SESSION_LIST_COLUMNS = sessionColumns("s", ["walk_seq"]);

export type SessionListOptions = {
  projectId?: string;
  agentClient?: string;
  query?: string;
  /** Completed within these days. */
  completedIn?: CalendarRange;
  limit?: number;
  page?: number;
  pageSize?: number;
  trackedOnly?: boolean;
  voided?: SessionVoidedFilter;
  commitSha?: string;
  inProgress?: "exclude" | "only";
  verification?: StoredVerificationState;
  /** Only the Sessions with a next step still open. */
  openItems?: "only";
};

/** A Sessions list as a caller asks for it: calendar dates of one zone, resolved by the store into `completedIn`. */
export type SessionListQuery = Omit<SessionListOptions, "completedIn"> & {
  from?: string;
  to?: string;
  /** IANA zone of `from` and `to`; without it, the server's zone. */
  timeZone?: string;
};

export const SESSION_NOT_IN_PROGRESS_SQL = sessionNotInProgressSql("s.");

/**
 * The Sessions of a commit prefix, as the driving table: a range read of `idx_sessions_commit_sha` (rather than LIKE,
 * which would not seek it), and a second one for upper-case shas stored by an older build or an import, then each
 * Session by its primary key. Each step names its index and the loop order is fixed (`CROSS JOIN`): as a filter
 * (`s.rowid IN (...)`) the planner chose between the rowid list and the table's other indexes.
 * Its parameters come first in every statement that reads it (`buildFilter`).
 */
function commitSource(commitSha: string): { from: string; parameters: string[] } {
  const prefixes = [...new Set([commitSha, commitSha.toUpperCase()])];
  const range = `SELECT c.id FROM ${throughIndex("idx_sessions_commit_sha", "c")} WHERE c.commit_sha >= ? AND c.commit_sha < ?`;
  return {
    from: `(${prefixes.map(() => range).join(" UNION ALL ")}) hit CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = hit.id`,
    parameters: prefixes.flatMap((prefix) => [
      prefix,
      prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1),
    ]),
  };
}

/**
 * How many Sessions one page by cursor examines when a filter tests each (S): the page then ends as `work_budget`, as the
 * thread list's does, so a filter no Session meets costs a page no more than one that all meet.
 */
const SESSION_EXAMINE_LIMIT = 2_000;

/**
 * What a count or a distinct read walks, and how it checks the project is tracked. A commit prefix names a few rows,
 * which drive; one project is a seek of its index (the project was checked once, `buildFilter`); across projects
 * (tracked or all), the project ids come first and each one's Sessions are a seek (`perTrackedProject`, `perProject`):
 * a seek skips each project's voided Sessions and reaches a date range by its completion key, where walking the
 * Sessions scanned every index entry. Sessions are read through the (project, voided, completed) index, and by Agent
 * through the (agent, project, voided) index: several indexes start with the project, and the name leaves one of
 * them, where the planner chose among them or a scan (docs/architecture.md, "資料庫沒有規劃器統計").
 * `open`: the rows of `open_sessions` stand in for the Sessions (`namedByOpenItems`).
 */
function countSource(
  options: Pick<SessionListOptions, "projectId" | "commitSha" | "voided" | "agentClient" | "trackedOnly">,
  open = false,
): {
  from: string;
  tracked: TrackedCheck;
} {
  if (options.commitSha) return { from: commitSource(options.commitSha).from, tracked: "row" };
  const byAgent = options.agentClient ? "idx_sessions_agent_client_project" : "idx_sessions_project_voided_completed";
  const index = open ? "idx_open_sessions_order" : byAgent;
  if (options.projectId) return { from: throughIndex(index, "s"), tracked: "row" };
  if (!options.trackedOnly) return { from: perProject(index, "s"), tracked: "row" };
  return { from: perTrackedProject(index, "s"), tracked: "projects-driven" };
}

/**
 * How a statement checks that a Session's project is tracked: `row` against the tracked projects read once
 * (`TRACKED_PROJECT_SQL`), in a statement with no project join; `projects-driven` by a walk that starts from the
 * tracked projects (`perTrackedProject`), which needs no check of its own.
 */
type TrackedCheck = "row" | "projects-driven";

function whereOf(clauses: readonly string[]): string {
  return clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
}

/**
 * The equalities of a filter, which name the rows of the read (`sessionsInOrder`). `inScope` false: the filter's one
 * project is not tracked, so no key names a row.
 */
function sessionKeys(options: SessionListOptions, inScope: boolean): SessionKeys {
  const { projectId, trackedOnly, voided = "exclude", agentClient, openItems } = options;
  const none = !inScope || (openItems && voided === "only");
  return {
    projects: none ? { id: null } : projectId ? { id: projectId } : trackedOnly ? "tracked" : "all",
    voided,
    ...(openItems ? { openItems } : agentClient ? { agentClients: storedCallerNames(agentClient) } : {}),
  };
}

/**
 * Whether the rows of `open_sessions` are all a whole pass needs. They hold the project and the place of every live
 * Session with an open next step, so the pass reads a range of their index and no Session. A condition on anything else
 * is on a column of the Session.
 */
function namedByOpenItems({ openItems, voided, query, ...rest }: SessionListOptions): boolean {
  const others = [rest.agentClient, rest.commitSha, rest.verification, rest.inProgress, query];
  return openItems !== undefined && voided !== "only" && !others.some(Boolean);
}

/** The Sessions one Agent client wrote, under every spelling it was stored by. */
function agentCondition(agentClient: string): { clause: string; parameters: string[] } {
  const parameters = storedCallerNames(agentClient);
  return { clause: `s.agent_client IN (${parameters.map(() => "?").join(", ")})`, parameters };
}

/**
 * The same equalities as conditions, for a statement that takes the whole WHERE. `open`: its rows are those of
 * `open_sessions` (`namedByOpenItems`).
 */
function keyConditions(options: SessionListOptions, inScope: boolean, open: boolean) {
  const clauses: string[] = [];
  const parameters: Array<string | number | null> = [];
  if (options.projectId) {
    clauses.push("s.project_id = ?");
    parameters.push(options.projectId);
  }

  if (options.agentClient && !options.openItems) {
    const agent = agentCondition(options.agentClient);
    clauses.push(agent.clause);
    parameters.push(...agent.parameters);
  }

  if (!inScope) clauses.push("0");
  if (open) return { clauses: [...clauses, OPEN_ITEMS_KEY_SQL("s")], parameters };

  const voided = options.voided ?? "exclude";
  if (voided !== "include") {
    const live = voided === "exclude";
    // By Agent, live or voided is a key of the Agent index, spelled as the index holds it.
    if (options.agentClient) clauses.push(`${SESSION_LIVE_KEY_SQL} = ${live ? 1 : 0}`);
    else clauses.push(live ? "s.voided_at IS NULL" : "s.voided_at IS NOT NULL");
  }
  if (options.openItems) {
    const named = openItemsCondition(options.projectId);
    clauses.push(named.clause);
    parameters.push(...named.parameters);
  }
  return { clauses, parameters };
}

/** A Session's place in a list: its completion and its `walk_seq`. */
export type SessionKey = readonly [string, number];

/** What the pages of one walk of a list read once, all in one snapshot: the projects' names, and those in the list. */
export interface WalkReads {
  readonly names: Map<string, string | null>;
  projects?: readonly string[];
}

/** The Sessions a walk of a list steps through; `inProgress` is a test on each row, which every step makes. */
type WalkOptions = Pick<SessionListOptions, "completedIn" | "projectId" | "trackedOnly"> &
  Required<Pick<SessionListOptions, "inProgress">>;

/** One step of a walk, and the key to go on after when more may follow. */
export interface SessionStep<Item> {
  readonly items: Item[];
  readonly next?: SessionKey;
}

/** A filter as SQL (`buildFilter`), and the words left to find in the text. */
interface SessionFilter extends SessionConditions {
  /** The same conditions for a read in display order: the keys, `completed`, and what is left to test on each row. */
  readonly sessions: SessionKeys;
  readonly rowTests: SessionConditions;
  /** Whether a condition tests each row. A commit prefix names its rows, and is a test here. */
  readonly tests: boolean;
  readonly terms: readonly string[];
  readonly warnings: string[];
  readonly completed: { readonly from?: string; readonly before?: string };
  /** The project names the filter had to read (`readProjectNames` adds to it). */
  readonly names: Map<string, string | null>;
}

/** The conditions no index of the display order holds as a key; `finished`: the Session is not in progress. */
function rowTestConditions(options: SessionListOptions, finished: string) {
  const clauses: string[] = [];
  const parameters: Array<string | number | null> = [];
  if (options.inProgress === "exclude") clauses.push(finished);
  else if (options.inProgress === "only") clauses.push(`NOT (${finished})`);
  if (options.verification) {
    // One nobody can read is shown as not supplied, with a mark (`shownState`), and is in no other list.
    const states = options.verification === "not_supplied" ? "IN (?, 'unreadable')" : "= ?";
    clauses.push(`${SESSION_VERIFICATION_SQL("s")} ${states}`);
    parameters.push(options.verification);
  }
  // The order of the open next steps does not hold the Agent, so there it is a test.
  if (options.openItems && options.agentClient) {
    const agent = agentCondition(options.agentClient);
    clauses.push(agent.clause);
    parameters.push(...agent.parameters);
  }
  return { clauses, parameters };
}

/** `filter` with its words as a test on each row: for a read the text index does not answer. */
function testingWords(filter: SessionFilter, searched?: SearchedText): SessionFilter {
  if (filter.terms.length === 0) return filter;
  return {
    ...filter,
    ...withWords(filter, filter.terms, searched),
    rowTests: withWords(filter.rowTests, filter.terms, searched),
    tests: true,
  };
}

type SessionMapper = (row: SessionRow) => WorkSessionRecord;
type PageInfoBuilder = (
  pageValue: number | undefined,
  pageSizeValue: number | undefined,
  total: number,
  maxPageSize?: number,
) => PageInfo;

/** The zone the date filters were read in, echoed only when the list had one. */
function zoneEcho(options: SessionListOptions): { timeZone?: string } {
  return options.completedIn ? { timeZone: options.completedIn.timeZone } : {};
}

/** A row of the list by cursor: the record's columns and its key. */
type ListedSessionRow = SessionRow & SessionKeyRow;

/** The window of a text search's per-record size cap, which a page by cursor names when it skipped a record. */
const SESSION_SEARCH_CAP = {
  window: "sessions.searchRowBytes",
  // The ranked search reads its own index, which holds these records whole.
  next: " Search the same words with work_search, which reads them.",
} as const;

/** The filters a list by cursor states as its keyset range (`KeysetQuery.range`), not in its filter. */
const KEYSET_RANGE_FILTERS = ["completedIn"] as const;

/** The cursor filter of a list: its options, the range as the instants it reads, without the options in `omit`. */
export function sessionListFilter(
  options: { completedIn?: CalendarRange },
  omit: readonly string[] = [],
): KeysetFilter {
  return keysetFilterOf({ ...options, completedIn: rangeFilterValue(options.completedIn) }, omit);
}

/**
 * The options `idx_sessions_project_voided_completed` has the columns for (its last one is the verification state), with
 * the ones that filter nothing.
 */
const COMPLETION_INDEX_FILTERS: ReadonlySet<string> = new Set([
  "projectId",
  "voided",
  "trackedOnly",
  "completedIn",
  "verification",
  "inProgress",
  "openItems",
  "query",
  "page",
  "pageSize",
  "limit",
] satisfies Array<keyof SessionListOptions>);

function usesOnly(options: SessionListOptions, known: ReadonlySet<string>): boolean {
  return Object.entries(options).every(([key, value]) => value === undefined || known.has(key));
}

export class SessionRepository {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly mapSession: SessionMapper,
    private readonly buildPageInfo: PageInfoBuilder,
  ) {}

  public list(options: SessionListOptions = {}): WorkSessionRecord[] {
    const filter = this.buildFilter(options);
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    // No project join (`withProjectNames`): the rows come in the list's order, so the statement stops at the limit.
    const rows = this.newest(options, filter, limit);
    return this.withProjectNames(rows, filter.names).map(this.mapSession);
  }

  private newest(options: SessionListOptions, filter: SessionFilter, limit: number): SessionRow[] {
    const indexed = indexedTextMatches(this.db, this.textQuery(options, filter));
    if (indexed) return [...this.readByIds<SessionRow>(sessionColumns("s"), indexed.first(limit))];
    const tested = testingWords(filter);
    // A test of each row pays for no merge key by key (`newestTested`); a commit prefix names its rows.
    if (tested.rowTests.clauses.length > 0 && !options.commitSha)
      return newestTested<SessionRow & SessionKeyRow>(this.db, tested.sessions, {
        completed: tested.completed,
        columns: SESSION_LIST_COLUMNS,
        tests: { sql: tested.rowTests.clauses.join(" AND "), parameters: tested.rowTests.parameters },
        limit,
      });
    const { sql, parameters } = this.display(options, tested);
    return prepared(this.db, `SELECT ${sessionColumns("s")} ${sql} LIMIT ?`).all(...parameters, limit) as SessionRow[];
  }

  /**
   * The newest of a report's Sessions, in one statement. Most Sessions of a period are its Sessions, so the list is read
   * in display order up to the limit (`display`). The ones in progress are few among many: there the projects drive and
   * the matches are sorted, as in `listReportIds`, which costs less than merging past every row that fails. `names`: as
   * in `buildFilter`. Without a `limit`, all of them.
   */
  public listForReport(options: SessionListOptions, names = new Map<string, string | null>()): WorkSessionRecord[] {
    const few = options.inProgress === "only";
    const filter = this.buildFilter(options, { names, ...(few ? { tracked: "projects-driven" } : {}) });
    const read = few
      ? {
          sql: `FROM ${countSource(options).from} ${whereOf(filter.clauses)} ORDER BY s.completed_at DESC, s.walk_seq DESC`,
          parameters: filter.parameters,
        }
      : this.display(options, filter);
    const rows = this.db
      .prepare(`SELECT ${sessionColumns("s")} ${read.sql} LIMIT ?`)
      .all(...read.parameters, options.limit ?? -1) as SessionRow[];
    return this.withProjectNames(rows, filter.names).map(this.mapSession);
  }

  /** The newest finished Sessions a report lists beside its period's: `continuedLater` or `updatedInPeriod`. */
  public listSpanningReport(read: SpanningRead, limit: number, names: Map<string, string | null>): WorkSessionRecord[] {
    const found = prepared(this.db, read.sql).all(...read.parameters, limit) as Array<{ id: string }>;
    if (found.length === 0) return [];
    const ids = found.map(({ id }) => id);
    return this.withProjectNames([...this.readByIds<SessionRow>(sessionColumns("s"), ids)], names).map(this.mapSession);
  }

  /** The WHERE clauses and parameters of a list, for the keyset readers that page the same rows another way. */
  public filterFor(options: SessionListOptions): {
    from: string;
    clauses: readonly string[];
    parameters: ReadonlyArray<string | number | null>;
  } {
    const filter = this.buildFilter(options);
    const { clauses, parameters } = withWords(filter, filter.terms);
    return { from: options.commitSha ? commitSource(options.commitSha).from : "sessions s", clauses, parameters };
  }

  /**
   * The same rows and order as `listPage`, read by keyset: `completeness.nextCursor` continues after the last row, so the
   * cost of a page does not grow with its depth. It is for display order; a walk that must reach every row uses `session-walk`.
   */
  public listByCursor(
    options: Omit<SessionListOptions, "page" | "pageSize" | "limit"> = {},
    request: {
      cursor?: string;
      limit?: number;
      /** @internal test-only: the rows a page examines, instead of `SESSION_EXAMINE_LIMIT` */
      examine?: number;
      /** `capped`: the Agent's list leaves out a Session over the size cap and says so. */
      searched?: SearchedText;
      /** The first page carries the exact total. */
      counted?: boolean;
      /**
       * The Agent's answer budget: the page is the longest prefix that fits it (`takePage`). `weigh` takes the Session as
       * the list statement read it, without its project's name, and `projectName` to ask for the name: a weight that
       * holds the name calls it, and the project is read then.
       */
      budget?: Omit<AnswerBudget<WorkSessionRecord, Omit<SessionListFrame, "project">>, "weigh"> & {
        weigh(session: Omit<WorkSessionRecord, "projectName">, projectName: () => string | undefined): number;
      };
      /** What the walk this page is of has read. */
      reads?: WalkReads;
    } = {},
  ): SessionCursorListResult | { outcome: "invalid_cursor"; reason: string } {
    // The completion bounds go to the keyset plan, which writes them and the cursor as one bound per side and binds
    // them to the cursor as its range.
    const parsed = this.buildFilter(options, request.reads);
    const { terms, warnings, completed, names } = parsed;
    const filter = sessionListFilter(options, KEYSET_RANGE_FILTERS);
    // Each row is mapped once, without its project's name: the list statement does not read it. A name is read by need.
    // `weigh` takes the row's record and `projectName` to ask for the name. A weight that holds the name asks
    // (work_list_sessions: a digest has it), and the project is read then, once per project and call (call by need, kept
    // in `names`): d' = |proj(W)| statements a page, W the rows `takePage` weighed (|W| <= L), about 19 VM steps each. The
    // names and the rows of an answer are one snapshot because the caller reads the answer in one read transaction
    // (`Store.listSessionsForAgent`, `getReportSources`, `listSessionsByCursor`, `listSessions`, `listSessionsPage`), not
    // because of the order of the statements. The user chose this for that list over
    // filter and refine (2026-12-17; #659 U1, docs/releases/1.8.0-notes.md). A weight that holds no name does not ask
    // (work_get_report: a source's preview): the names of the page by the lower bounds are read in one statement before
    // `exact` takes its records, 11 + 8d VM steps; with no `exact`, once for the page returned.
    const unnamed = new WeakMap<ListedSessionRow, WorkSessionRecord>();
    const toUnnamed = (row: ListedSessionRow): WorkSessionRecord => {
      const known = unnamed.get(row);
      if (known) return known;
      const record = this.mapSession(row);
      unnamed.set(row, record);
      return record;
    };
    const nameOf = (row: ListedSessionRow): string | undefined => {
      this.readProjectNames([row], names);
      return names.get(row.project_id) ?? undefined;
    };
    /** The records of `rows` with their names: one statement for the names the call does not hold yet. */
    const toRecords = (rows: readonly ListedSessionRow[]): WorkSessionRecord[] => {
      this.readProjectNames(rows, names);
      return rows.map((row) => ({ ...toUnnamed(row), projectName: names.get(row.project_id) ?? undefined }));
    };
    const { budget } = request;
    // F before the rows are read: a search may still add its skipped-records warning and window, so both are reserved.
    const keysetBudget = budget && {
      capacity:
        budget.capacity -
        budget.frame({
          warnings: [
            ...warnings,
            ...(terms.length > 0 ? [widestOverBoundWarning(SESSION_SEARCH_ROW_BYTES, SESSION_SEARCH_CAP.next)] : []),
          ],
          windows: terms.length > 0 ? [SESSION_SEARCH_CAP.window] : [],
        }),
      weigh: (row: ListedSessionRow) => budget.weigh(toUnnamed(row), () => nameOf(row)),
      ...(budget.exact ? { exact: (rows: readonly ListedSessionRow[]) => budget.exact!(toRecords(rows)) } : {}),
    };
    const keysetRequest = {
      cursor: request.cursor,
      limit: request.limit,
      filter,
      range: completed,
      ...(keysetBudget ? { budget: keysetBudget } : {}),
    };
    const index = textIndexState(this.db);
    const read = () => {
      const indexed = indexedTextMatches(this.db, this.textQuery(options, parsed, request.searched, index));
      if (indexed)
        return runKeysetRows<ListedSessionRow>(this.db, SESSIONS_BY_COMPLETED, keysetRequest, (plan) =>
          this.readByIds<ListedSessionRow>(
            SESSION_LIST_COLUMNS,
            indexed.first(plan.fetchLimit, {
              sql: plan.whereSql,
              parameters: plan.whereParameters,
              ...(plan.from ? { notAfter: String(plan.from[0]) } : {}),
            }),
          ),
        );
      const tested = testingWords(parsed, request.searched);
      // A commit prefix names its rows; any other filter that tests rows examines a bounded number of them.
      if (tested.tests && !options.commitSha)
        return this.testedPage<ListedSessionRow>(
          SESSION_LIST_COLUMNS,
          tested,
          keysetRequest,
          request.reads,
          request.examine,
        );
      return runKeyset<ListedSessionRow>(this.db, SESSIONS_BY_COMPLETED, keysetRequest, (plan) => {
        const page = this.display(options, tested, { after: plan.from as SessionKey | undefined });
        return { sql: `SELECT ${SESSION_LIST_COLUMNS} ${page.sql} LIMIT ?`, parameters: page.parameters };
      });
    };
    const { value: page, scan } =
      terms.length > 0
        ? runListSearchScan(this.db, 1, read, SESSION_SEARCH_ROW_BYTES)
        : { value: read(), scan: undefined };
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    const count = request.counted ? () => this.count(options, index, request.searched) : undefined;
    const said = searchedPageFields({ cursor: request.cursor, page, scan, count, warnings }, SESSION_SEARCH_CAP);
    return {
      outcome: "sessions",
      items: toRecords(page.items),
      ...said,
      ...zoneEcho(options),
      ...(request.cursor === undefined ? this.unreadableLeftOut(options, index) : {}),
    };
  }

  /** The Session's place in a list. */
  public keyOf(sessionId: string): SessionKey {
    const row = prepared(
      this.db,
      `SELECT s.completed_at, s.walk_seq FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ?`,
    ).get(sessionId) as unknown as SessionKeyRow;
    return [row.completed_at, row.walk_seq];
  }

  /**
   * `listByCursor` from a key instead of a cursor, for a list made of these Sessions that writes its own cursors. `next`
   * is the key to go on after; a page of a filter that tests rows can be short, even empty, and still have one.
   */
  public listAfter(
    options: WalkOptions,
    after: SessionKey | undefined,
    limit: number,
    reads: WalkReads,
  ): SessionStep<WorkSessionRecord> {
    return this.stepAfter(options, after, reads, ({ cursor }) => {
      const page = this.listByCursor(options, { cursor, limit, reads });
      if (page.outcome !== "sessions") throw new Error(`A list refused its own cursor: ${page.reason}.`);
      return page;
    });
  }

  /** The Sessions of `listAfter` and its `next`, by id alone: a list that needs no more of them reads no text of them. */
  public idsAfter(
    options: WalkOptions,
    after: SessionKey | undefined,
    limit: number,
    reads: WalkReads,
  ): SessionStep<{ readonly id: string }> {
    return this.stepAfter(options, after, reads, (request) => {
      const tested = this.buildFilter(options, reads);
      const page = this.testedPage<SessionKeyRow & { id: string }>(
        "s.id, s.completed_at, s.walk_seq",
        tested,
        { ...request, limit },
        reads,
      );
      if ("outcome" in page) throw new Error(`A list refused its own cursor: ${page.reason}.`);
      return page;
    });
  }

  /** The page `read` gives after the key `after`, with the key its own cursor holds. */
  private stepAfter<Item>(
    options: WalkOptions,
    after: SessionKey | undefined,
    reads: WalkReads,
    read: (request: KeysetQuery & { cursor?: string }) => { items: Item[]; completeness: Completeness },
  ): SessionStep<Item> {
    const query = {
      filter: sessionListFilter(options, KEYSET_RANGE_FILTERS),
      range: this.buildFilter(options, reads).completed,
    };
    const scope = keysetScope(this.db);
    const place = after && { completed_at: after[0], walk_seq: after[1] };
    const cursor = place && resumeCursor(SESSIONS_BY_COMPLETED, place, undefined, query, scope);
    const { items, completeness } = read({ ...query, cursor });
    if (!("nextCursor" in completeness) || completeness.nextCursor === undefined) return { items };
    const next = readKeysetCursor(SESSIONS_BY_COMPLETED, completeness.nextCursor, query, scope);
    if ("outcome" in next) throw new Error(`A list refused its own cursor: ${next.reason}.`);
    return { items, next: [String(next[0]), Number(next[1])] };
  }

  /** A page by cursor of a filter that tests each row: it ends as `work_budget` after `examine` rows. */
  private testedPage<Row extends SessionKeyRow>(
    columns: string,
    { sessions, completed, rowTests }: SessionFilter,
    request: KeysetRequest<Row>,
    reads: Partial<WalkReads> = {},
    examine = SESSION_EXAMINE_LIMIT,
  ) {
    let goesOnAfter: (() => Row | undefined) | undefined;
    return runKeysetRows<Row>(
      this.db,
      SESSIONS_BY_COMPLETED,
      request,
      (plan) => {
        const tested = testedInOrder<Row>(this.db, sessions, {
          completed,
          after: plan.from as SessionKey | undefined,
          columns,
          tests: { sql: rowTests.clauses.join(" AND "), parameters: rowTests.parameters },
          first: plan.fetchLimit,
          examine,
          projects: (reads.projects ??= projectIdsOf(this.db, sessions)),
        });
        // The key of the last examined row is all a cursor reads of it.
        goesOnAfter = () => tested.goesOnAfter() as Row | undefined;
        return tested.rows;
      },
      undefined,
      () => goesOnAfter?.(),
    );
  }

  public listPage(options: SessionListOptions = {}): SessionListResult {
    const index = textIndexState(this.db);
    return { ...this.listPageRows(options, index), ...zoneEcho(options), ...this.unreadableLeftOut(options, index) };
  }

  /** The Sessions a list may miss because nobody can read what its filter, or its search, asks of them. */
  private unreadableLeftOut(
    options: SessionListOptions,
    index: TextIndexState,
  ): Pick<SessionListResult, "unreadableSessions"> {
    const verification = this.unplacedCount(options, index);
    const searchedText = options.query ? this.unsearchedCount(options, index) : 0;
    return verification + searchedText === 0
      ? {}
      : {
          unreadableSessions: { ...(verification ? { verification } : {}), ...(searchedText ? { searchedText } : {}) },
        };
  }

  private unsearchedCount(options: SessionListOptions, index: TextIndexState): number {
    const { filter } = this.wholeFilter(options);
    return filter.terms.length > 0 ? unreadableTextCount(this.db, this.textQuery(options, filter, "every", index)) : 0;
  }

  /** Those a filter by verification, or for the ones in progress, cannot place. One that asks for those without any lists them, marked. */
  private unplacedCount(options: SessionListOptions, index: TextIndexState): number {
    const placed =
      options.verification === undefined ? options.inProgress !== "only" : options.verification === "not_supplied";
    if (placed) return 0;
    const unreadable: SessionListOptions = { ...options, verification: "unreadable", inProgress: undefined };
    // Nearly always none: the words are looked for only where there is one.
    const any = this.unreadableStates({ ...unreadable, query: undefined });
    return any > 0 && options.query ? this.count(unreadable, index).count : any;
  }

  /**
   * How many `options`, a filter without words by a verification nobody can read, finds. The path index passes over each
   * such Session, so no others are read than those it passed over or is behind on.
   */
  private unreadableStates(options: SessionListOptions): number {
    const unsettled = options.commitSha ? undefined : unsettledIds(this.db, SESSION_PATHS, "session");
    if (unsettled?.length === 0) return 0;
    if (!unsettled) {
      const { from, filter } = this.wholeFilter(options);
      return this.countFiltered(from, filter);
    }
    const { clauses, parameters } = this.buildFilter(options);
    const from = `${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`;
    return this.countFiltered(from, { clauses, parameters: [idListJson(unsettled), ...parameters] });
  }

  private listPageRows(options: SessionListOptions, index: TextIndexState): SessionListResult {
    // One parse serves the total and the page: they differ only in what drives them.
    const { from, filter } = this.wholeFilter(options);
    const { warnings, names } = filter;
    // The completion index holds the verification state, so a filter by it is counted and paged without the rows, but for
    // those whose state only the row can tell.
    const countedInIndex = !filter.tests || usesOnly(options, COMPLETION_INDEX_FILTERS);
    // Any other total reads every row of the scope, so the same pass gives the page.
    if (!countedInIndex || filter.terms.length > 0) {
      return { ...this.listMatchesPage(options, filter, index), ...(warnings.length > 0 ? { warnings } : {}) };
    }
    const pageInfo = this.buildPageInfo(options.page, options.pageSize, this.countFiltered(from, filter), 100);
    // The page's place is counted in keys: no row before it is read.
    const place = { limit: pageInfo.pageSize, offset: (pageInfo.page - 1) * pageInfo.pageSize };
    const page = filter.tests ? this.indexPage(from, filter, place) : this.display(options, filter, place);
    const rows = prepared(this.db, `SELECT ${sessionColumns("s")} ${page.sql}`).all(...page.parameters) as SessionRow[];
    return {
      outcome: "sessions",
      items: this.withProjectNames(rows, names).map(this.mapSession),
      pageInfo,
    };
  }

  /**
   * The exact number of Sessions the pages of `listByCursor` hold in all, counted as the page-number list counts its
   * total. Without words, O(the Sessions the filter's keys name), read from the index alone where it holds them. With
   * words, by `matches`; `capped` leaves out the Sessions over the size cap, as the pages do, and counts them.
   */
  private count(options: SessionListOptions, index: TextIndexState, searched?: SearchedText): SearchCount {
    const { from, filter } = this.wholeFilter(options);
    if (filter.terms.length === 0) return { count: this.countFiltered(from, filter), overBound: 0 };
    const count = () => this.matches(options, filter, index, searched).count();
    const { value, scan } = runListSearchScan(this.db, 1, count, SESSION_SEARCH_ROW_BYTES);
    return { count: value, overBound: scan.overBound };
  }

  /** The Sessions of a filter without words. */
  private countFiltered(from: string, { clauses, parameters }: SessionConditions): number {
    const row = prepared(this.db, `SELECT COUNT(*) AS count FROM ${from} ${whereOf(clauses)}`).get(...parameters);
    return (row as { count: number }).count;
  }

  /** The page at `place` of a filter whose tests the completion index holds: chosen by index entries, then read by key. */
  private indexPage(
    from: string,
    { clauses, parameters }: SessionFilter,
    place: { limit: number; offset: number },
  ): { sql: string; parameters: SQLInputValue[] } {
    return {
      sql: `FROM (SELECT s.walk_seq FROM ${from} ${whereOf(clauses)}
          ORDER BY s.completed_at DESC, s.walk_seq DESC LIMIT ? OFFSET ?) walk
        CROSS JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = walk.walk_seq`,
      parameters: [...parameters, place.limit, place.offset],
    };
  }

  /**
   * The neighbors and the place of one Session in the filtered list, whichever page it is on. The list's order is the
   * total order K = (completed_at, walk_seq), both descending, over the filtered set F (`buildFilter`, as the list):
   *
   *   next = max{ r in F : K(r) < K(s) }      previous = min{ r in F : K(r) > K(s) }
   *   position = |{ r in F : K(r) > K(s) }| + 1      total = |F|
   *
   * With index keys only, the two neighbors are a keyset seek with LIMIT 1 each (O(P log N), P the projects), and one
   * COUNT reads position, total and whether s is in F (O(|F|), as the list's total): at most four rows reach Node.js. A
   * filter that tests rows is one pass, as the list's page, with window functions that take all four from it
   * (O(M log M) at most for M matches). The caller holds one read transaction.
   */
  public adjacent(sessionId: string, options: SessionListOptions): AdjacentSessionsResult {
    const current = this.db
      .prepare(
        `SELECT s.completed_at, s.walk_seq, s.project_id, ${PROJECT_COLUMN_SQL("s", "status")} AS project_status
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
         WHERE s.id = ?`,
      )
      .get(sessionId) as (SessionKeyRow & { project_id: string; project_status: PolicyStatus }) | undefined;
    if (!current) return { outcome: "not_found" };
    if (options.trackedOnly && current.project_status !== "tracked")
      return refusal({ projectStatus: current.project_status, reason: undefined }, { projectId: current.project_id });
    if (options.projectId && options.projectId !== current.project_id) return { outcome: "not_found" };
    // The one project of the filter is the Session's, checked above, so the filter need not read it again.
    const scope = options.projectId ? { ...options, trackedOnly: false } : options;
    const { from, filter } = this.wholeFilter(scope);
    const index = textIndexState(this.db);
    const place =
      filter.tests || filter.terms.length > 0
        ? this.adjacentInPass(current, scope, filter, index)
        : this.adjacentByKey(current, scope, from, filter);
    return { ...place, ...this.unreadableLeftOut(scope, index) };
  }

  private adjacentInPass(
    current: SessionKeyRow,
    options: SessionListOptions,
    filter: SessionFilter,
    index: TextIndexState,
  ): AdjacentSessionsResult {
    const { warnings } = filter;
    const row = this.matches(options, filter, index).place(current);
    if (!row) return { outcome: "not_found" };
    return {
      outcome: "adjacent",
      previousId: row.previous_id,
      nextId: row.next_id,
      position: row.position,
      total: row.total,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  private adjacentByKey(
    current: SessionKeyRow,
    options: SessionListOptions,
    from: string,
    filter: SessionFilter,
  ): AdjacentSessionsResult {
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM((s.completed_at, s.walk_seq) > (?, ?)), 0) AS newer,
                COALESCE(SUM(s.walk_seq = ?), 0) AS member
         FROM ${from} ${whereOf(filter.clauses)}`,
      )
      .get(current.completed_at, current.walk_seq, current.walk_seq, ...filter.parameters) as {
      total: number;
      newer: number;
      member: number;
    };
    if (totals.member === 0) return { outcome: "not_found" };
    const neighbor = (direction: "asc" | "desc"): string | null => {
      const { sql, parameters } = this.display(options, filter, {
        direction,
        after: [current.completed_at, current.walk_seq],
      });
      const row = this.db.prepare(`SELECT s.id ${sql} LIMIT 1`).get(...parameters) as { id: string } | undefined;
      return row?.id ?? null;
    };
    return {
      outcome: "adjacent",
      previousId: neighbor("asc"),
      nextId: neighbor("desc"),
      position: totals.newer + 1,
      total: totals.total,
      ...(filter.warnings.length > 0 ? { warnings: filter.warnings } : {}),
    };
  }

  /**
   * The list in display order from `request`, as the FROM and WHERE of a statement that adds its columns and LIMIT. The
   * filter's equalities and its completion range are index keys (`sessionsInOrder`), so no row they reject is read; the
   * other conditions (state, text, start, change) test each row handed over. A commit prefix names its few rows, which
   * are tested and sorted.
   */
  private display(
    options: SessionListOptions,
    { sessions, clauses, parameters, rowTests, completed }: SessionFilter,
    request: Omit<SessionOrderRequest, "completed"> = {},
  ): { sql: string; parameters: SQLInputValue[] } {
    if (options.commitSha) {
      const { direction = "desc", after } = request;
      const [completedAt, walkSeq] = SESSIONS_BY_COMPLETED.columns;
      const bounds = keyBoundsSql(
        [
          { ...completedAt!, direction },
          { ...walkSeq!, direction },
        ],
        undefined,
        after,
      );
      return {
        sql: `FROM ${commitSource(options.commitSha).from} WHERE ${clauses.join(" AND ") || "1 = 1"} ${bounds.sql}
          ORDER BY s.completed_at ${direction.toUpperCase()}, s.walk_seq ${direction.toUpperCase()}`,
        parameters: [...parameters, ...bounds.parameters],
      };
    }
    const order = sessionsInOrder(sessions, { ...request, completed });
    return {
      sql: `FROM ${order.from} ${whereOf(rowTests.clauses)}`,
      parameters: [...order.parameters, ...rowTests.parameters],
    };
  }

  public listReportIds(options: { completedIn: ClosedCalendarRange; projectId?: string }): string[] {
    const { clauses, parameters } = this.buildFilter(
      { ...options, trackedOnly: true, inProgress: "exclude" },
      { tracked: "projects-driven" },
    );
    const index = "idx_sessions_project_voided_completed";
    const rows = this.db
      .prepare(
        `SELECT s.id FROM ${options.projectId ? throughIndex(index, "s") : perTrackedProject(index, "s")}
       WHERE ${clauses.join(" AND ")} ORDER BY s.completed_at DESC, s.walk_seq DESC`,
      )
      .all(...parameters) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  /**
   * One page of a report synthesis request's saved sources that are still eligible (live, finished, tracked, of the
   * request's scope, completed or updated by its snapshot time), in the order the request saved them. The key is the
   * position in that fixed list (mathematical: a snapshot list's key is its position); keyset, so a page reads the IDs
   * after the cursor's position, its rows and one more, and its cost does not grow with its depth. The IDs before the
   * position are cut off in JavaScript, not skipped in SQL: `json_each` has no index on its key, so `ids.key > ?` would
   * still step over every earlier element.
   */
  public walkReportSources(
    requestId: string,
    ids: readonly string[],
    options: { projectId?: string; requestedAt?: string },
    request: {
      cursor?: string;
      limit?: number;
      budget?: {
        capacity: number;
        weigh(session: WorkSessionRecord): number;
        exact?(sessions: readonly WorkSessionRecord[]): readonly number[];
      };
    },
  ):
    | { outcome: "sessions"; items: WorkSessionRecord[]; completeness: Completeness }
    | { outcome: "invalid_cursor"; reason: string } {
    const sources = [...new Set(ids)];
    const scope = options.projectId ?? null;
    const requestedAt = options.requestedAt ?? null;
    const records = new WeakMap<RequestSourceRow, WorkSessionRecord>();
    const toRecord = (row: RequestSourceRow): WorkSessionRecord => {
      const known = records.get(row);
      if (known) return known;
      const record = this.mapSession(row);
      records.set(row, record);
      return record;
    };
    const { budget } = request;
    const page = runKeyset<RequestSourceRow>(
      this.db,
      REPORT_REQUEST_SOURCES,
      {
        cursor: request.cursor,
        limit: request.limit,
        filter: { requestId },
        ...(budget
          ? {
              budget: {
                capacity: budget.capacity,
                weigh: (row: RequestSourceRow) => budget.weigh(toRecord(row)),
                ...(budget.exact
                  ? { exact: (rows: readonly RequestSourceRow[]) => budget.exact!(rows.map(toRecord)) }
                  : {}),
              },
            }
          : {}),
      },
      (plan) => {
        const start = plan.from === undefined ? 0 : Number(plan.from[0]) + 1;
        // No ORDER BY: the loop runs over json_each first (CROSS JOIN), which yields the list in order; sorting by the
        // position would read every remaining source before the first row comes out.
        return {
          sql: `SELECT ${sessionColumns("s")}, ${PROJECT_NAME_SQL("s")} AS project_name, ids.key + ? AS position
            FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
            WHERE s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("s")} AND (? IS NULL OR s.project_id = ?)
              AND ${SESSION_NOT_IN_PROGRESS_SQL} AND (? IS NULL OR s.completed_at <= ? OR s.updated_at <= ?)
              ${plan.whereSql} LIMIT ?`,
          parameters: [
            start,
            JSON.stringify(sources.slice(start)),
            scope,
            scope,
            requestedAt,
            requestedAt,
            requestedAt,
            ...plan.whereParameters,
          ],
        };
      },
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    return { outcome: "sessions", items: page.items.map(toRecord), completeness: page.completeness };
  }

  /** How many of a request's saved sources are still eligible: the first page's coverage, O(saved sources). */
  public countReportSources(ids: readonly string[], options: { projectId?: string; requestedAt?: string }): number {
    const scope = options.projectId ?? null;
    const requestedAt = options.requestedAt ?? null;
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
         WHERE s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("s")} AND (? IS NULL OR s.project_id = ?)
           AND ${SESSION_NOT_IN_PROGRESS_SQL} AND (? IS NULL OR s.completed_at <= ? OR s.updated_at <= ?)`,
      )
      .get(idListJson(ids), scope, scope, requestedAt, requestedAt, requestedAt) as { count: number };
    return row.count;
  }

  public distinctCommitShas(options: SessionListOptions, limit: number): string[] {
    const source = countSource(options);
    const filter = this.buildFilter(options, { tracked: source.tracked });
    const { clauses, parameters } = withWords(filter, filter.terms, "capped");
    const where = whereOf(clauses);
    const { value: rows } = runListSearchScan(
      this.db,
      1,
      () =>
        this.db
          .prepare(
            `SELECT DISTINCT lower(s.commit_sha) AS commit_sha
             FROM ${source.from}
             ${where}
             LIMIT ?`,
          )
          .all(...parameters, limit) as Array<{ commit_sha: string }>,
      SESSION_SEARCH_ROW_BYTES,
    );
    return rows.map((row) => row.commit_sha);
  }

  /** The Agent filter's options: clients with a live Session of a tracked project, by a loose index scan. */
  public listAgentClients(): string[] {
    return distinctAgentClients(this.db, "sessions");
  }

  /** One Session read by id carries its write revision: what a save or a private selection is made against. */
  private withRevision(row: SessionRow): WorkSessionRecord {
    const record = this.mapSession(row);
    return row.change_seq === undefined
      ? record
      : { ...record, writeRevision: sessionRevision(readConnectionDatabaseId(this.db), row.change_seq) };
  }

  /**
   * The record with the call it was last written from (`StoredCall`), which is not part of the record and so reaches no
   * reader of Sessions. One read.
   */
  public getByIdWithCall(
    sessionId: string,
  ): (StoredCall & { record: WorkSessionRecord; row: { request_fingerprint: string | null } }) | undefined {
    const row = prepared(
      this.db,
      `SELECT ${sessionColumns("s", ["change_seq", "request_fingerprint"])}, ${PROJECT_NAME_SQL("s")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ?`,
    ).get(sessionId) as (SessionRow & { request_fingerprint: string | null }) | undefined;
    if (!row) return undefined;
    const { request_fingerprint: cell, ...session } = row;
    return { record: this.withRevision(session), row: { request_fingerprint: cell }, ...readFinalizeCell(cell) };
  }

  /**
   * What the call a record was last written from left, as much as telling a repeat from a new write needs: the print of
   * its request and its verification status. One read; the whole record is not built.
   */
  public storedCallOf(
    sessionId: string,
  ): { fingerprint: string | null; verification?: { status?: unknown } } | undefined {
    const row = prepared(
      this.db,
      `SELECT s.request_fingerprint, s.verification_json
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ?`,
    ).get(sessionId) as { request_fingerprint: string | null; verification_json: string | null } | undefined;
    if (!row) return undefined;
    const verification = withoutWord(readVerification(row.verification_json), "running");
    const { fingerprint } = readFinalizeCell(row.request_fingerprint);
    return { fingerprint, ...(verification ? { verification } : {}) };
  }

  /** True when another project's Session holds the key; only the fact is read, never the record. */
  public keyHeldByOtherProject(idempotencyKey: string, projectId: string): boolean {
    return (
      this.db
        .prepare(`SELECT 1 AS held FROM ${SESSION_BY_KEY} WHERE s.idempotency_key = ? AND s.project_id <> ? LIMIT 1`)
        .get(idempotencyKey, projectId) !== undefined
    );
  }

  public getById(sessionId: string): WorkSessionRecord | undefined {
    const row = prepared(
      this.db,
      `SELECT ${sessionColumns("s", ["change_seq"])}, ${PROJECT_NAME_SQL("s")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
         WHERE s.id = ?`,
    ).get(sessionId) as SessionRow | undefined;
    return row ? this.withRevision(row) : undefined;
  }

  private listMatchesPage(
    options: SessionListOptions,
    filter: SessionFilter,
    index: TextIndexState,
  ): SessionListResult {
    const { pageInfo, ids } = this.matches(options, filter, index).page((total) =>
      this.buildPageInfo(options.page, options.pageSize, total, 100),
    );
    const rows = [...this.readByIds<SessionRow>(sessionColumns("s"), ids)];
    return { outcome: "sessions", items: this.withProjectNames(rows, filter.names).map(this.mapSession), pageInfo };
  }

  /** What a count or a pass over every Session of the filter reads (`countSource`), and the filter for it. */
  private wholeFilter(options: SessionListOptions): { from: string; filter: SessionFilter } {
    const open = namedByOpenItems(options);
    const { from, tracked } = countSource(options, open);
    // The text index is not driven by the projects, so a search checks each row's.
    return { from, filter: this.buildFilter(options, { tracked: options.query ? "row" : tracked, open }) };
  }

  /** The Sessions that meet the filter and hold its words, when every one of them has to be found. */
  private matches(
    options: SessionListOptions,
    filter: SessionFilter,
    index: TextIndexState,
    searched?: SearchedText,
  ): SessionTextMatches {
    return sessionTextMatches(this.db, this.textQuery(options, filter, searched, index));
  }

  private textQuery(
    options: SessionListOptions,
    filter: SessionFilter,
    searched: SearchedText = "every",
    unsettled = textIndexState(this.db),
  ): SessionTextQuery {
    return {
      words: filter.terms,
      source: countSource(options).from,
      sourceIsNarrow: options.commitSha !== undefined,
      completed: filter.completed,
      searched,
      filter,
      unsettled,
    };
  }

  /**
   * The rows of `ids`, each by its key and read as it is asked for, in the order of the list: the loop runs over
   * `json_each` first.
   */
  private readByIds<Row extends SessionRow>(columns: string, ids: readonly string[]): IterableIterator<Row> {
    return this.db
      .prepare(
        `SELECT ${columns}
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
      )
      .iterate(idListJson(ids)) as IterableIterator<Row>;
  }

  /**
   * The names of the projects `rows` belong to that `names` does not hold yet, in one statement that drives the
   * projects' primary key from those ids (d projects: one execution, d rows), and kept in `names`, so a project is read
   * once for the whole call whichever of its rows asks first. `names` is the call's: the filter's one tracked project,
   * then what each page or row asked for. A page reads them in one statement (the page returned, or with `exact` the page by
   * the lower bounds); a weight that asks for a name reads that project then (`listByCursor`). A `projects` join in a
   * list statement is a loop whose place and index the planner chooses (docs/architecture.md, "資料庫沒有規劃器統計").
   * A project that is gone has no name (null).
   */
  private readProjectNames(rows: readonly SessionRow[], names: Map<string, string | null>): void {
    const unknown = [...new Set(rows.map((row) => row.project_id))].filter((id) => !names.has(id));
    if (unknown.length === 0) return;
    const found = this.db
      .prepare(`SELECT p.id, p.name FROM ${byIdList("sqlite_autoindex_projects_1", "p")} ON p.id = ids.value`)
      .all(idListJson(unknown)) as Array<{ id: string; name: string }>;
    for (const id of unknown) names.set(id, null);
    for (const project of found) names.set(project.id, project.name);
  }

  /** `rows` with their project names: the one function every list across projects reads them through. */
  private withProjectNames(rows: SessionRow[], names: Map<string, string | null>): SessionRow[] {
    this.readProjectNames(rows, names);
    return rows.map((row) => ({ ...row, project_name: names.get(row.project_id) ?? null }));
  }

  /** Its name goes into `names`, whose projects are known to be tracked. */
  private isTracked(projectId: string, names: Map<string, string | null>): boolean {
    if (names.has(projectId)) return true;
    const project = prepared(this.db, "SELECT name, status FROM projects WHERE id = ?").get(projectId) as
      { name: string; status: string } | undefined;
    if (project?.status !== "tracked") return false;
    names.set(projectId, project.name);
    return true;
  }

  /**
   * The WHERE of a list besides its words (`terms`). `completedIn` is one range on `s.completed_at`
   * (`completed`). `tracked` says how a statement that takes the whole WHERE checks the
   * project is tracked (`TrackedCheck`). A condition goes into the keys or into the row tests, and nowhere else.
   * `names` holds the tracked projects the caller's snapshot has read, which are not read again. `open`: the WHERE is
   * for the rows of `open_sessions` (`namedByOpenItems`).
   */
  private buildFilter(
    options: SessionListOptions,
    {
      tracked = "row",
      names = new Map(),
      open = false,
    }: { tracked?: TrackedCheck; names?: Map<string, string | null>; open?: boolean } = {},
  ): SessionFilter {
    const rowTests = rowTestConditions(options, SESSION_NOT_IN_PROGRESS_SQL);
    // A list of tracked projects reads its one project here, once: the check is a clause (`0` when the project is not
    // tracked), and the name is a constant of the list. Any other list reads no project here: a name is read by need,
    // when a row or a weight asks for it (`readProjectNames`), so a walk of ids or an empty page reads none.
    const inScope = !options.projectId || !options.trackedOnly || this.isTracked(options.projectId, names);
    const keys = keyConditions(options, inScope, open);
    const { terms, warnings } = parseListSearchTerms(options.query ?? "");
    const completed = intersectInstants({ from: options.completedIn?.start, before: options.completedIn?.end });
    const range = instantClauses("s.completed_at", completed);
    const trackedRow = options.trackedOnly && !options.projectId && tracked === "row";
    const sourceParameters = options.commitSha ? commitSource(options.commitSha).parameters : [];
    return {
      clauses: [
        ...keys.clauses,
        ...range.clauses,
        ...rowTests.clauses,
        // Last, so a row the Session's own filters reject is never checked against the tracked projects.
        ...(trackedRow ? [TRACKED_PROJECT_SQL("s")] : []),
      ],
      parameters: [...sourceParameters, ...keys.parameters, ...range.parameters, ...rowTests.parameters],
      sessions: sessionKeys(options, inScope),
      // These statements have the row by then, and the list's own may read the index alone.
      rowTests: rowTestConditions(options, rowNotInProgressSql("s.")),
      tests: Boolean(options.commitSha) || rowTests.clauses.length > 0,
      terms,
      warnings,
      completed,
      names,
    };
  }
}
