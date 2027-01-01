import type { DatabaseSync } from "node:sqlite";
import {
  CALENDAR_RANGE_RULES,
  FIRST_INSTANT,
  isCalendarRangeIssue,
  KEYSET_CURSOR_SHAPES,
  parseListSearchTerms,
  readingZone,
  resolveCalendarRange,
  type AnswerBudget,
  type CalendarRange,
  type DecisionFollowUpCounts,
  type DecisionFollowUpState,
  type ListedSessionDecision,
  type ListSessionDecisionsInput,
  type PolicyDecision,
  type ProjectRecord,
  type SessionDecisionListFrame,
  type SessionDecisionListQueryResult,
  type SessionDecisionListStatus,
  type SessionDecisionOrigin,
  type SessionDecisionPageResult,
} from "@work-intelligence/core";
import { SESSION_DECISIONS_PAGE_LIMIT } from "@work-intelligence/schema";
import { throughIndex } from "./database-schema.js";
import { refusal, type Refusal } from "./policy-helper.js";
import { prepared } from "./prepared-statements.js";
import { rangeClauses, rangeFilterValue } from "./query/calendar-range.js";
import {
  keysetFilterOf,
  runKeysetMerged,
  type KeysetFilter,
  type KeysetPage,
  type KeysetRefusal,
  type KeysetRequest,
  type KeysetSpec,
} from "./query/keyset.js";
import { followUpLevelSql, followUpOfLevel, isLeftUnreadableSql, levelsOfState } from "./query/decision-follow-up.js";
import { PROJECT_NAME_SQL, TRACKED_PROJECT_IDS_SQL } from "./query/single-candidate.js";
import { LIVE_DECISION_SQL } from "./query/validity.js";
import { holdsWordSql } from "./search-fold.js";
import { listedDecisionColumns, toDecision, type SessionDecisionRow } from "./session-decision-service.js";
import { runReadTransaction } from "./sqlite-transaction.js";

type DecisionListRow = SessionDecisionRow & {
  session_title: string;
  session_completed_at: string;
  session_walk_seq: number;
  project_name: string;
  open_items: number;
};

interface DecisionListDependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
  countPending(projectId?: string): number;
}

interface DecisionGroup {
  origin: SessionDecisionOrigin;
  /** NULL where the state was not asked for, or no user made the decision. */
  level: number | null;
  /** Whether nobody can read what they left, where the state was asked for. */
  unreadable: 0 | 1 | null;
  decisions: number;
}

/** The conditions of a list on one project's decisions, for its pages and its counts alike. */
interface DecisionFilter {
  from: string;
  /** Every condition but the origin, the state and the completion range. */
  clauses: readonly string[];
  parameters: readonly string[];
  origin?: string;
  followUp?: DecisionFollowUpState;
  range?: CalendarRange;
  /** What a cursor is bound to besides the range. */
  cursorFilter: KeysetFilter;
}

/** A Session's place in the list of Sessions, then the decision's in its Session: every column the same way round. */
const PLACE_IN_SESSIONS: readonly KeysetSpec<DecisionListRow>["columns"][number][] = [
  { sql: "s.walk_seq", direction: "desc", kind: "integer", read: (row) => row.session_walk_seq },
  { sql: "-d.position", direction: "desc", kind: "integer", read: (row) => 0 - row.position },
];

/** Newest Session first, a Session's decisions in their order. One row value seeks the live-Session index to a page. */
const DECISIONS_BY_COMPLETED: KeysetSpec<DecisionListRow> = {
  ...KEYSET_CURSOR_SHAPES.decisionsByCompleted,
  class: "display",
  columns: [
    { sql: "s.completed_at", direction: "desc", kind: "timestamp", read: (row) => row.session_completed_at },
    ...PLACE_IN_SESSIONS,
  ],
  defaultLimit: 50,
  maxLimit: SESSION_DECISIONS_PAGE_LIMIT,
};

/** Newest review first; an imported verdict without a time comes last. */
const DECISIONS_BY_REVIEWED: KeysetSpec<DecisionListRow> = {
  ...KEYSET_CURSOR_SHAPES.decisionsByReviewed,
  class: "display",
  columns: [
    {
      sql: `COALESCE(d.reviewed_at, '${FIRST_INSTANT}')`,
      direction: "desc",
      kind: "timestamp",
      read: (row) => row.reviewed_at ?? FIRST_INSTANT,
    },
    ...PLACE_IN_SESSIONS,
  ],
  defaultLimit: 50,
  maxLimit: SESSION_DECISIONS_PAGE_LIMIT,
};

/** A status as it reads (`readReviewStatus`): a stored `pending` waits only when an Agent decided alone. */
const STATUS_SQL: Record<SessionDecisionListStatus, string | undefined> = {
  pending: "d.origin = 'agent_autonomous' AND d.review_status = 'pending'",
  confirmed: "(d.review_status = 'confirmed' OR (d.review_status = 'pending' AND d.origin <> 'agent_autonomous'))",
  rejected: "d.review_status = 'rejected'",
  promoted: "d.review_status = 'promoted'",
  agent_reviewed: "d.origin = 'agent_autonomous' AND d.reviewed_by = 'agent'",
  all: undefined,
};

/**
 * One project's decisions (alias `d`) with their live Sessions (alias `s`); the project id is the one parameter. The
 * two statuses with a partial index read their own decisions and sort them, any other the project's Sessions in list
 * order, so a page stops at its last row.
 */
function decisionsFrom(status: SessionDecisionListStatus): string {
  if (status === "pending" || status === "agent_reviewed") {
    const index =
      status === "pending" ? "idx_session_decisions_pending_project" : "idx_session_decisions_agent_reviewed";
    return `${throughIndex(index, "d")}
      CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = d.session_id
      WHERE d.project_id = ? AND s.voided_at IS NULL`;
  }
  return `${throughIndex("idx_sessions_project_voided_completed", "s")}
    CROSS JOIN ${throughIndex("idx_session_decisions_session_position", "d")} ON d.session_id = s.id
    WHERE s.project_id = ? AND s.voided_at IS NULL`;
}

const LIST_COLUMNS = `${listedDecisionColumns("d")}, s.title AS session_title, s.completed_at AS session_completed_at,
  s.walk_seq AS session_walk_seq, ${PROJECT_NAME_SQL("s")} AS project_name,
  (SELECT COUNT(*) FROM ${throughIndex("idx_outstanding_items_session", "i")}
    WHERE i.source_session_id = s.id AND i.status = 'pending') AS open_items`;

function toListed(row: DecisionListRow): ListedSessionDecision {
  return { ...toDecision(row), projectName: row.project_name, sessionOpenItemCount: row.open_items };
}

function decisionFilter(
  input: ListSessionDecisionsInput,
  status: SessionDecisionListStatus,
  terms: readonly string[],
  { project, range }: { project?: ProjectRecord; range?: CalendarRange },
): DecisionFilter {
  const retired = input.retired ?? "exclude";
  const live = LIVE_DECISION_SQL("d");
  return {
    from: decisionsFrom(status),
    clauses: [
      ...(retired === "include" ? [] : [retired === "only" ? `NOT ${live}` : live]),
      ...(STATUS_SQL[status] ? [STATUS_SQL[status]] : []),
      ...terms.map(() => holdsWordSql("d.text")),
    ],
    parameters: terms,
    origin: input.origin,
    followUp: input.followUp,
    range,
    cursorFilter: keysetFilterOf({
      projectId: project?.id,
      status,
      retired,
      origin: input.origin,
      followUp: input.followUp,
      terms,
    }),
  };
}

/** The conditions a page has and the counts do not: the origin and the state asked for. */
function askedClauses({ origin, followUp }: DecisionFilter): { clauses: string[]; parameters: string[] } {
  return {
    clauses: [
      ...(origin ? ["d.origin = ?"] : []),
      ...(followUp
        ? [`d.origin = 'user_requested' AND ${followUpLevelSql("d")} IN (${levelsOfState(followUp).join(", ")})`]
        : []),
    ],
    parameters: origin ? [origin] : [],
  };
}

/** What `SessionDecisionList.count` answers of the groups of every project it read. */
function countGroups(groups: readonly DecisionGroup[], filter: DecisionFilter) {
  const states: DecisionFollowUpCounts = { open: 0, unknown: 0, done: 0, doneSelfReported: 0, not_needed: 0, rule: 0 };
  let total = 0;
  let unspecifiedOriginCount = 0;
  let unread = 0;
  for (const { origin, level, unreadable, decisions } of groups) {
    const followUp = level === null ? undefined : followUpOfLevel(level);
    if (followUp) states[followUp.state] += decisions;
    if (followUp?.selfReported) states.doneSelfReported += decisions;
    if (unreadable) unread += decisions;
    if (origin === "unspecified") unspecifiedOriginCount += decisions;
    if ((filter.origin ?? origin) === origin && (filter.followUp ?? followUp?.state) === followUp?.state)
      total += decisions;
  }
  return { total, unspecifiedOriginCount, followUpCounts: unread > 0 ? { ...states, unreadable: unread } : states };
}

/** Whether a list is of every waiting decision of its scope: no condition of it leaves one out. */
function listsEveryPending(input: ListSessionDecisionsInput): boolean {
  const { status, followUp, q, from, to, retired, origin } = input;
  return (
    (status ?? "pending") === "pending" &&
    parseListSearchTerms(q ?? "").terms.length === 0 &&
    !(from || to || followUp) &&
    (retired ?? "exclude") === "exclude" &&
    (origin ?? "agent_autonomous") === "agent_autonomous"
  );
}

export class SessionDecisionList {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: DecisionListDependencies,
  ) {}

  /** `page`, with the waiting decisions of its project (or of every tracked one) in the same snapshot. */
  public list(input: ListSessionDecisionsInput = {}): SessionDecisionListQueryResult {
    return runReadTransaction(this.db, () => {
      const page = this.page(input);
      if (page.outcome !== "session_decisions") return page;
      // The first page of every waiting decision has already counted them, as its total.
      const counted = listsEveryPending(input) ? page.total : undefined;
      return { ...page, pendingCount: counted ?? this.dependencies.countPending(page.project?.id) };
    });
  }

  /**
   * One page (keyset paging, the projects' lists merged) and, on the first, the exact counts, all in one snapshot. A
   * page seeks its place and reads on to its last row, past the decisions the filter rejects; the counts read every
   * decision of the scope and its period. The words are compared with the stored text, so no index can be behind.
   */
  public page(
    input: ListSessionDecisionsInput,
    answer?: AnswerBudget<ListedSessionDecision, SessionDecisionListFrame>,
  ): SessionDecisionPageResult {
    const range =
      input.from || input.to
        ? resolveCalendarRange(input, readingZone(input.timeZone), CALENDAR_RANGE_RULES.open)
        : undefined;
    if (range && isCalendarRangeIssue(range)) return range;
    const scope = this.scopeOf(input);
    if ("outcome" in scope) return scope;
    const status = input.status ?? (input.followUp ? "all" : "pending");
    const { terms, warnings } = parseListSearchTerms(input.q ?? "");
    const filter = decisionFilter(input, status, terms, { ...scope, range });
    return runReadTransaction(this.db, () => {
      const projects = scope.project
        ? [scope.project.id]
        : (prepared(this.db, TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map(({ id }) => id);
      const frame: SessionDecisionListFrame = {
        ...(scope.project ? { project: { id: scope.project.id, name: scope.project.name } } : {}),
        ...(input.cursor === undefined ? this.count(filter, projects) : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
      const page = this.read(status === "agent_reviewed" ? "reviewed" : "completed", filter, projects, {
        cursor: input.cursor,
        limit: input.limit,
        ...(answer
          ? {
              budget: {
                capacity: answer.capacity - answer.frame(frame),
                weigh: (row: DecisionListRow) => answer.weigh(toListed(row)),
              },
            }
          : {}),
      });
      if ("outcome" in page) return { outcome: page.outcome, reason: page.reason };
      return {
        outcome: "session_decisions",
        ...frame,
        items: page.items.map(toListed),
        completeness: page.completeness,
        ...(range ? { timeZone: range.timeZone } : {}),
      };
    });
  }

  private scopeOf({
    projectRoot,
    projectId,
  }: ListSessionDecisionsInput): { project?: ProjectRecord } | Refusal<{ projectRoot?: string; projectId?: string }> {
    if (!projectRoot && !projectId) return {};
    const policy = projectRoot
      ? this.dependencies.checkProjectRoot(projectRoot)
      : this.dependencies.checkProjectById(projectId!);
    const asked = projectRoot ? { projectRoot: policy.canonicalRoot } : { projectId };
    if (!policy.allowed || !policy.project) return refusal(policy, asked);
    if (projectId && projectId !== policy.project.id) {
      const reason = "Project root and id do not identify the same tracked project.";
      return refusal({ projectStatus: "tracked", reason }, { ...asked, projectId });
    }
    return { project: policy.project };
  }

  /**
   * The decisions every page of the list holds in all, those whose origin nobody recorded, whatever the origin asked
   * for, and, of a list of the user's decisions, those in each state, whatever the state asked for.
   */
  private count(
    filter: DecisionFilter,
    projects: readonly string[],
  ): Pick<SessionDecisionListFrame, "total" | "unspecifiedOriginCount" | "followUpCounts"> {
    const completed = rangeClauses("s.completed_at", filter.range);
    const ofUser = filter.followUp !== undefined || filter.origin === "user_requested";
    const statement = prepared(
      this.db,
      `SELECT d.origin, ${ofUser ? `iif(d.origin = 'user_requested', ${followUpLevelSql("d")}, NULL)` : "NULL"} AS level,
         ${ofUser ? `iif(d.origin = 'user_requested', ${isLeftUnreadableSql("d")}, NULL)` : "NULL"} AS unreadable, COUNT(*) AS decisions
       FROM ${[filter.from, ...completed.clauses, ...filter.clauses].join(" AND ")} GROUP BY 1, 2, 3`,
    );
    const groups = projects.flatMap(
      (projectId) =>
        statement.all(projectId, ...completed.parameters, ...filter.parameters) as unknown as DecisionGroup[],
    );
    const { followUpCounts, ...counts } = countGroups(groups, filter);
    return { ...counts, ...(ofUser ? { followUpCounts } : {}) };
  }

  private read(
    order: "completed" | "reviewed",
    filter: DecisionFilter,
    projects: readonly string[],
    request: Omit<KeysetRequest<DecisionListRow>, "filter" | "range">,
  ): KeysetPage<DecisionListRow> | KeysetRefusal {
    const { range } = filter;
    const byCompleted = order === "completed";
    // The range is one bound with the cursor where the completion leads the key, else a condition on every row.
    const completed = rangeClauses("s.completed_at", byCompleted ? undefined : range);
    const asked = askedClauses(filter);
    const clauses = [filter.from, ...completed.clauses, ...filter.clauses, ...asked.clauses];
    const parameters = [...completed.parameters, ...filter.parameters, ...asked.parameters];
    return runKeysetMerged<DecisionListRow, string>(
      this.db,
      byCompleted ? DECISIONS_BY_COMPLETED : DECISIONS_BY_REVIEWED,
      {
        ...request,
        ...(byCompleted
          ? { filter: filter.cursorFilter, range: { from: range?.start, before: range?.end } }
          : { filter: { ...filter.cursorFilter, completed: rangeFilterValue(range) ?? null } }),
      },
      projects,
      (plan, projectId) => ({
        sql: `SELECT ${LIST_COLUMNS} FROM ${clauses.join(" AND ")} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
        parameters: [projectId, ...parameters, ...plan.whereParameters],
      }),
    );
  }
}
