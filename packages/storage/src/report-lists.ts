import type { DatabaseSync } from "node:sqlite";
import {
  COMPLETE,
  KEYSET_CURSOR_SHAPES,
  type AttentionCursorRefusal,
  type Hotspot,
  type ReportDecisions,
  type ReportEvidenceKind,
  type ReportHeadList,
  type ReportInsight,
  type ReportListHead,
  type ReportListItems,
  type ReportListName,
  type ReportListPage,
  type ReportPage,
  type ReportPageRisk,
  type ReportSource,
  type ReportSpanningList,
  type SessionDecisionRecord,
  type TimelineDayTotal,
  type WorkReport,
  type WorkSessionRecord,
  type ClosedCalendarRange,
} from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { rowsOf } from "./prepared-statements.js";
import { OPEN_DECISION_SQL } from "./query/attention-index-sql.js";
import {
  keyBoundsSql,
  keysetFilterOf,
  keysetScope,
  mergeInKeyOrder,
  readKeysetCursor,
  resumeCursor,
  type KeysetQuery,
  type KeysetSpec,
} from "./query/keyset.js";
import type { SessionKeyRow } from "./query/keyset-specs.js";
import { byIdList, idListJson, perTrackedProject, TRACKED_PROJECT_IDS_SQL } from "./query/single-candidate.js";
import {
  continuedLaterSql,
  countSpanning,
  newestFirst,
  startedEarlierSql,
  updatedInPeriodSql,
  type SpanningRead,
} from "./query/spanning-sessions.js";
import { LIVE_DECISION_SQL, SESSION_VERIFICATION_SQL } from "./query/validity.js";
import { digestSpanningSession, NO_FILES_SQL, NO_HANDOFF_SQL, reportSessionFilter } from "./report-service.js";
import { reportSources } from "./report-source-evidence.js";
import type { ReportRiskFact } from "./report-wording.js";
import { toDecision, type SessionDecisionRow } from "./session-decision-service.js";
import { currentDataRevision } from "./session-receipt.js";
import {
  SESSION_NOT_IN_PROGRESS_SQL,
  type SessionKey,
  type SessionRepository,
  type SessionStep,
  type WalkReads,
} from "./session-repository.js";

/** The finished Sessions of a period: what every list of a report is made of. */
export interface ReportListScope {
  readonly range: ClosedCalendarRange;
  readonly projectId?: string;
}

export interface ReportListFilter {
  readonly evidenceKind?: ReportEvidenceKind;
  readonly evidenceQuery?: string;
}

/** `scope`, with what the steps of one answer's walk have read of its projects. */
interface WalkedScope extends ReportListScope {
  readonly reads: WalkReads;
}

interface ListPlace extends SessionKeyRow {
  readonly revision: number;
}

interface ListRead<Item> {
  page(after: SessionKey | undefined): SessionStep<Item>;
  /** How many the whole list has; `first` is its first page. */
  total(first: SessionStep<Item>): number;
}

/** The Sessions one step of a walk reads. */
const STEP = 100;
/** A page of a list made of a period's Sessions ends after the step that brings it to so many items. */
const PAGE = 50;
/** The most Sessions a page examines, however few of them have an item. */
const EXAMINE = 2_000;
const SHORT_PAGE = 20;

const REPORT_LIST: KeysetSpec<ListPlace> = {
  ...KEYSET_CURSOR_SHAPES.reportLists,
  class: "display",
  columns: [
    { sql: "completed_at", direction: "desc", kind: "timestamp", read: (row) => row.completed_at },
    { sql: "walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
    { sql: "data_revision", direction: "asc", kind: "integer", read: (row) => row.revision },
  ],
  defaultLimit: STEP,
  maxLimit: STEP,
};

const WAITS_SQL = `(${OPEN_DECISION_SQL("d.")})`;
const DECIDED_SQL = `${LIVE_DECISION_SQL("d")} AND NOT ${WAITS_SQL}`;
const HAS_FILES_SQL = `NOT (${NO_FILES_SQL})`;

/** How many pieces of evidence of each kind a Session `s` has without a text query (`filterReportEvidence`). */
const EVIDENCE_COUNT_SQL: Record<ReportEvidenceKind, string> = {
  handoff: `(NOT ${NO_HANDOFF_SQL})`,
  verification: `(${SESSION_VERIFICATION_SQL("s")} <> 'not_supplied')`,
  "changed-files": `(${HAS_FILES_SQL})`,
  event: `EXISTS (SELECT 1 FROM ${throughIndex("idx_events_session_occurred", "e")}
    WHERE e.session_id = s.id AND e.type IN ('verification', 'note', 'closing'))`,
  attached: `(SELECT COUNT(*) FROM ${throughIndex("idx_evidence_session_live", "e")}
    WHERE e.session_id = s.id AND e.voided_at IS NULL)`,
};

/** The first `limit` items of a list, or all it has when fewer, and how many it has. */
function firstItems<Item>(read: ListRead<Item>, limit: number): { items: Item[]; total: number } {
  const items: Item[] = [];
  const total = read.total({ items });
  const wanted = Math.min(limit, total);
  let after: SessionKey | undefined;
  while (items.length < wanted) {
    const page = read.page(after);
    items.push(...page.items);
    if (!page.next) break;
    after = page.next;
  }
  return { items, total };
}

/** The Session changed files and did not verify all of it: `unverified` in SQL is the total of what this keeps. */
function isUnverified({ changedFiles, verification }: WorkSessionRecord): boolean {
  return changedFiles.length > 0 && (verification?.status !== "passed" || Boolean(verification.gaps?.length));
}

/** A report's risks as its page names them: first the data risks, in the order of their facts, then the hotspots. */
function pageRisks(
  worded: readonly ReportInsight[],
  { risks = [], hotspots = [] }: { risks?: readonly ReportRiskFact[]; hotspots?: readonly Hotspot[] },
): ReportPageRisk[] {
  const beside = [
    ...risks.map(({ code, withoutFiles }) => ({ code, withoutFiles })),
    ...hotspots.map(({ failedCount }) => ({ code: "hotspot" as const, failedCount })),
  ];
  return worded.map(({ sourceSessionIds: [newestSessionId], ...risk }, index) => ({
    ...risk,
    ...beside[index]!,
    newestSessionId,
  }));
}

/**
 * The lists of a report, each read to its last row. A list is in the order of its Sessions, newest completion first
 * with `walk_seq` as the tail, so a page goes on strictly after a key: no row twice, none left out. A cursor also holds
 * the data revision of the page before it, and any write since then refuses it as `data_changed`: the reader starts
 * again from the first page instead of joining pages of two states. The caller holds one read transaction.
 */
export class ReportListReader {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly sessions: Pick<SessionRepository, "keyOf" | "listAfter" | "idsAfter" | "listSpanningReport">,
  ) {}

  /** `report`, read with `rows: "page"` and what was read beside it, with where each of its lists goes on. */
  public page(
    report: WorkReport,
    scope: ReportListScope,
    read: { days?: TimelineDayTotal[]; risks?: readonly ReportRiskFact[]; hotspots?: readonly Hotspot[] },
  ): ReportPage {
    const {
      sourceSessionIds: _ids,
      completedWork: _completed,
      evidence: _evidence,
      decisions: _decisions,
      projects,
      risks,
      ...page
    } = report;
    const { total: cut = {}, ...lists } = report.spanning;
    const head = (list: ReportHeadList, shown: readonly { id: string }[], total: number): ReportListHead => {
      if (shown.length >= total) return { total };
      return { total, nextCursor: this.cursor(this.queryOf(list, scope, {}), this.sessions.keyOf(shown.at(-1)!.id)) };
    };
    const spanning = (list: ReportSpanningList) => head(list, lists[list], cut[list] ?? lists[list].length);
    return {
      ...page,
      spanning: lists,
      projects: projects.map(({ sourceSessionIds: _sources, ...project }) => project),
      risks: pageRisks(risks, read),
      lists: {
        sessions: head("sessions", report.sessions, report.totals.sessions),
        startedEarlier: spanning("startedEarlier"),
        continuedLater: spanning("continuedLater"),
        updatedInPeriod: spanning("updatedInPeriod"),
        inProgress: head("inProgress", report.inProgress.sessions, report.inProgress.total),
      },
      days: read.days ?? [],
    };
  }

  public list<Name extends ReportListName>(
    list: Name,
    scope: ReportListScope,
    { cursor, ...filter }: ReportListFilter & { cursor?: string },
  ): ReportListPage<Name> | AttentionCursorRefusal {
    const query = this.queryOf(list, scope, filter);
    const place = cursor === undefined ? undefined : this.placeOf(cursor, query);
    if (place && "outcome" in place) return place;
    const read = this.reads({ ...scope, reads: { names: new Map() } }, filter)[list]();
    const page = read.page(place);
    const { items, next } = page;
    return {
      outcome: "report_list",
      list,
      items,
      ...(place ? {} : { total: read.total(page) }),
      completeness: next
        ? { state: "partial", reason: "page_limit", nextCursor: this.cursor(query, next, place) }
        : COMPLETE,
    };
  }

  /**
   * The decisions of the period, `limit` of them, newest work first: the lists `pendingDecisions` and
   * `decidedDecisions` together, which share no decision and leave none out. Each is in the order of its Sessions, so
   * the first `limit` of both hold the first `limit` of the two merged.
   */
  public decisions(scope: ReportListScope, limit = Infinity): ReportDecisions {
    const reads = this.reads({ ...scope, reads: { names: new Map() } }, {});
    const pending = firstItems(reads.pendingDecisions(), limit);
    const decided = firstItems(reads.decidedDecisions(), limit);
    const completed = (decision: SessionDecisionRecord) => Date.parse(decision.sessionCompletedAt!);
    const items = [...pending.items, ...decided.items].sort((left, right) => completed(right) - completed(left));
    return { total: pending.total + decided.total, items: items.slice(0, limit) };
  }

  private queryOf(list: ReportListName, { range, projectId }: ReportListScope, filter: ReportListFilter): KeysetQuery {
    return {
      filter: keysetFilterOf({ list, projectId, ...filter }),
      range: { from: range.start, before: range.end },
    };
  }

  private cursor(query: KeysetQuery, [completed_at, walk_seq]: SessionKey, after?: SessionKey): string {
    const revision = currentDataRevision(this.db);
    const from = after && [...after, revision];
    return resumeCursor(REPORT_LIST, { completed_at, walk_seq, revision }, from, query, keysetScope(this.db));
  }

  private placeOf(cursor: string, query: KeysetQuery): SessionKey | AttentionCursorRefusal {
    const values = readKeysetCursor(REPORT_LIST, cursor, query, keysetScope(this.db));
    if ("outcome" in values) return values;
    const [completedAt, walkSeq, revision] = values;
    if (revision !== currentDataRevision(this.db)) return { outcome: "invalid_cursor", reason: "data_changed" };
    return [String(completedAt), Number(walkSeq)];
  }

  private reads(
    scope: WalkedScope,
    filter: ReportListFilter,
  ): { [Name in ReportListName]: () => ListRead<ReportListItems[Name]> } {
    const { range, projectId } = scope;
    const { evidenceKind, evidenceQuery } = filter;
    const evidenceOf = (sessions: readonly WorkSessionRecord[]) =>
      reportSources(this.db, sessions, undefined, filter).filter(({ evidence }) => evidence.length > 0);
    const whole = (after?: SessionKey) => this.walk(scope, after, STEP);
    const kinds = evidenceKind ? [EVIDENCE_COUNT_SQL[evidenceKind]] : Object.values(EVIDENCE_COUNT_SQL);
    return {
      sessions: () => this.made(scope, whole, (sessions) => [...sessions], "1"),
      unverified: () =>
        this.made(
          scope,
          whole,
          (sessions) => sessions.filter(isUnverified),
          `(${SESSION_VERIFICATION_SQL("s")} <> 'passed' AND ${HAS_FILES_SQL})`,
        ),
      decidedDecisions: () =>
        this.made(
          scope,
          (after) => this.sessions.idsAfter(this.walked(scope), after, STEP, scope.reads),
          (sessions) =>
            this.decisionsOf(
              sessions.map(({ id }) => id),
              DECIDED_SQL,
            ),
          `(SELECT COUNT(*) FROM ${throughIndex("idx_session_decisions_session_position", "d")}
            WHERE d.session_id = s.id AND ${DECIDED_SQL})`,
        ),
      evidence: () => {
        const read = this.made(scope, whole, evidenceOf, `(${kinds.join(" + ")})`);
        // The text is compared in Node.js (`filterReportEvidence`), so only reading the period tells how much holds it.
        return evidenceQuery?.trim()
          ? { ...read, total: (first) => this.countEvidence(scope, evidenceOf, first) }
          : read;
      },
      pendingDecisions: () => this.pendingDecisions(scope),
      startedEarlier: () => this.spanning((after) => startedEarlierSql(range, projectId, after)),
      continuedLater: () => this.spanning((after) => continuedLaterSql(range, projectId, after)),
      updatedInPeriod: () => this.spanning((after) => updatedInPeriodSql(range, projectId, after)),
      inProgress: () => ({
        page: (after) => {
          const { items, next } = this.walk(scope, after, SHORT_PAGE, "only");
          return { items: items.map(digestSpanningSession), next };
        },
        total: () => this.sum(scope, "1", "in_progress"),
      }),
    };
  }

  /**
   * A list made of the period's Sessions: `step` reads as much of the next of them as `itemsOf` needs to make its items,
   * and `countSql` is how many that is for one `s`.
   */
  private made<Session, Item>(
    scope: ReportListScope,
    step: (after?: SessionKey) => SessionStep<Session>,
    itemsOf: (sessions: readonly Session[]) => Item[],
    countSql: string,
  ): ListRead<Item> {
    return {
      page: (after) => {
        const items: Item[] = [];
        let next = after;
        for (let examined = 0; examined < EXAMINE && items.length < PAGE; examined += STEP) {
          const found = step(next);
          items.push(...itemsOf(found.items));
          next = found.next;
          if (!next) break;
        }
        return { items, next };
      },
      total: () => this.sum(scope, countSql),
    };
  }

  private walked({ range, projectId }: ReportListScope, inProgress: "exclude" | "only" = "exclude") {
    return { completedIn: range, projectId, trackedOnly: true, inProgress };
  }

  private walk(scope: WalkedScope, after: SessionKey | undefined, limit: number, inProgress?: "only") {
    return this.sessions.listAfter(this.walked(scope, inProgress), after, limit, scope.reads);
  }

  private sum({ range, projectId }: ReportListScope, sql: string, state?: "in_progress"): number {
    const filter = reportSessionFilter(range, projectId, state);
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(${sql}), 0) AS total FROM ${filter.from} WHERE ${filter.sql}`)
      .get(...filter.parameters) as { total: number };
    return row.total;
  }

  private countEvidence(
    scope: WalkedScope,
    evidenceOf: (sessions: readonly WorkSessionRecord[]) => ReportSource[],
    first: SessionStep<ReportSource>,
  ): number {
    const pieces = (sources: readonly ReportSource[]) =>
      sources.reduce((sum, { evidence }) => sum + evidence.length, 0);
    let total = pieces(first.items);
    let { next } = first;
    while (next) {
      const step = this.walk(scope, next, STEP);
      total += pieces(evidenceOf(step.items));
      next = step.next;
    }
    return total;
  }

  private spanning(read: (after?: SessionKey) => SpanningRead): ListRead<ReportListItems["startedEarlier"]> {
    return {
      page: (after) => {
        const found = this.sessions.listSpanningReport(newestFirst(read(after)), SHORT_PAGE + 1, new Map());
        const items = found.slice(0, SHORT_PAGE).map(digestSpanningSession);
        return { items, ...(found.length > SHORT_PAGE ? { next: this.sessions.keyOf(items.at(-1)!.id) } : {}) };
      },
      total: () => countSpanning(this.db, read()),
    };
  }

  /**
   * Each project's Sessions with a decision that waits are a range of `idx_open_sessions_order` in the list's order, so
   * a page reads the Sessions it lists and one more per project, not the period.
   */
  private pendingDecisions({ range, projectId }: ReportListScope): ListRead<SessionDecisionRecord> {
    const given = projectId !== undefined;
    const period = { from: range.start, before: range.end };
    const columns = [
      { sql: "o.completed_at", direction: "desc", kind: "timestamp" },
      { sql: "o.walk_seq", direction: "desc", kind: "integer" },
    ] as const;
    const finished = `CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = +o.session_id
      WHERE o.kind = 'decision' AND ${SESSION_NOT_IN_PROGRESS_SQL}`;
    return {
      page: (after) => {
        const projects = given
          ? [projectId]
          : (this.db.prepare(TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map(({ id }) => id);
        const bounds = keyBoundsSql([...columns], period, after);
        const found = mergeInKeyOrder(
          projects.map((project) =>
            rowsOf<SessionKeyRow & { id: string }>(
              this.db,
              `SELECT o.session_id AS id, o.completed_at, o.walk_seq
               FROM ${throughIndex("idx_open_sessions_order", "o")} ${finished} AND o.project_id = ? ${bounds.sql}
               ORDER BY o.completed_at DESC, o.walk_seq DESC LIMIT ?`,
              [project, ...bounds.parameters, SHORT_PAGE + 1],
            ),
          ),
          (left, right) =>
            left.completed_at === right.completed_at
              ? right.walk_seq - left.walk_seq
              : left.completed_at < right.completed_at
                ? 1
                : -1,
          SHORT_PAGE + 1,
        );
        const listed = found.slice(0, SHORT_PAGE);
        const last = listed.at(-1);
        return {
          items: this.decisionsOf(
            listed.map(({ id }) => id),
            WAITS_SQL,
          ),
          ...(last && found.length > listed.length ? { next: [last.completed_at, last.walk_seq] } : {}),
        };
      },
      total: () => {
        const bounds = keyBoundsSql([...columns], period, undefined);
        const row = this.db
          .prepare(
            `SELECT COALESCE(SUM((SELECT COUNT(*) FROM ${throughIndex("idx_session_decisions_open", "d")}
                WHERE d.session_id = o.session_id AND ${WAITS_SQL})), 0) AS total
             FROM ${perTrackedProject("idx_open_sessions_order", "o", given)} ${finished} ${bounds.sql}`,
          )
          .get(...(given ? [projectId] : []), ...bounds.parameters);
        return (row as { total: number }).total;
      },
    };
  }

  /** The decisions `kept` takes of the Sessions `ids`, in the order of `ids` and then their own. */
  private decisionsOf(ids: readonly string[], kept: string): SessionDecisionRecord[] {
    if (ids.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT d.id, d.session_id, d.project_id, d.position, d.text, d.origin, d.review_status, d.reviewed_at,
                d.knowledge_id, d.reviewed_by, d.review_reason, d.review_request_id,
                s.title AS session_title, s.completed_at AS session_completed_at
         FROM ${byIdList("idx_session_decisions_session_position", "d")} ON d.session_id = ids.value
         CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = +d.session_id
         WHERE ${kept} ORDER BY ids.key, d.position`,
      )
      .all(idListJson(ids)) as unknown as SessionDecisionRow[];
    return rows.map(toDecision);
  }
}
