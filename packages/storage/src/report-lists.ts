import type { DatabaseSync } from "node:sqlite";
import {
  COMPLETE,
  KEYSET_CURSOR_SHAPES,
  type AttentionCursorRefusal,
  type Hotspot,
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
  type TimelineDayTotal,
  type WorkReport,
  type WorkSessionRecord,
} from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import {
  keysetFilterOf,
  keysetScope,
  readKeysetCursor,
  resumeCursor,
  type KeysetQuery,
  type KeysetSpec,
} from "./query/keyset.js";
import type { SessionKeyRow } from "./query/keyset-specs.js";
import {
  continuedLaterSql,
  countSpanning,
  newestFirst,
  startedEarlierSql,
  updatedInPeriodSql,
  type SpanningRead,
} from "./query/spanning-sessions.js";
import { SESSION_VERIFICATION_SQL } from "./query/validity.js";
import type { ReportDecisionReader } from "./report-decisions.js";
import {
  countUnreadable,
  periodSessions,
  sessionsRead,
  SHORT_PAGE,
  STEP,
  sumOfSessions,
  type ListRead,
  type ReportListScope,
  type WalkedScope,
} from "./report-period-reads.js";
import {
  digestSpanningSession,
  FILES_UNREADABLE_SQL,
  HAS_FILES_SQL,
  NO_HANDOFF_SQL,
  unreadableTotals,
} from "./report-service.js";
import { reportSources } from "./report-source-evidence.js";
import type { ReportRiskFact } from "./report-wording.js";
import { currentDataRevision } from "./session-receipt.js";
import { statesSql } from "./session-verification.js";
import type { SessionKey, SessionRepository, SessionStep } from "./session-repository.js";

export interface ReportListFilter {
  readonly evidenceKind?: ReportEvidenceKind;
  readonly evidenceQuery?: string;
}

interface ListPlace extends SessionKeyRow {
  readonly revision: number;
}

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

/** How many pieces of evidence of each kind a Session `s` has without a text query (`filterReportEvidence`). */
const EVIDENCE_COUNT_SQL: Record<ReportEvidenceKind, string> = {
  handoff: `(NOT ${NO_HANDOFF_SQL})`,
  verification: `(${SESSION_VERIFICATION_SQL("s")} IN ${statesSql("reported")})`,
  "changed-files": HAS_FILES_SQL,
  event: `EXISTS (SELECT 1 FROM ${throughIndex("idx_events_session_occurred", "e")}
    WHERE e.session_id = s.id AND e.type IN ('verification', 'note', 'closing'))`,
  attached: `(SELECT COUNT(*) FROM ${throughIndex("idx_evidence_session_live", "e")}
    WHERE e.session_id = s.id AND e.voided_at IS NULL)`,
};

const VERIFICATION_UNREADABLE_SQL = `(${SESSION_VERIFICATION_SQL("s")} = 'unreadable')`;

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
    private readonly sessions: Pick<SessionRepository, "keyOf" | "listAfter" | "listSpanningReport">,
    private readonly decisions: ReportDecisionReader,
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
      ...(place ? {} : { total: read.total(page), ...unreadableTotals(read.unreadable?.()) }),
      completeness: next
        ? { state: "partial", reason: "page_limit", nextCursor: this.cursor(query, next, place) }
        : COMPLETE,
    };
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
    const unreadable = (sql: string) => countUnreadable(this.db, scope, sql);
    const kinds = evidenceKind ? [EVIDENCE_COUNT_SQL[evidenceKind]] : Object.values(EVIDENCE_COUNT_SQL);
    return {
      sessions: () => sessionsRead(this.db, scope, whole, (sessions) => [...sessions], "1"),
      unverified: () => ({
        ...sessionsRead(
          this.db,
          scope,
          whole,
          (sessions) => sessions.filter(isUnverified),
          `(${SESSION_VERIFICATION_SQL("s")} <> 'passed' AND ${HAS_FILES_SQL})`,
        ),
        // One whose verification nobody can read is listed, marked: nothing says it passed.
        unreadable: () => ({
          changedFiles: unreadable(`(${SESSION_VERIFICATION_SQL("s")} <> 'passed' AND ${FILES_UNREADABLE_SQL})`),
          verification: 0,
        }),
      }),
      decidedDecisions: () => this.decisions.decided(scope),
      evidence: () => {
        const asks = (kind: ReportEvidenceKind) => evidenceKind === undefined || evidenceKind === kind;
        const read = {
          ...sessionsRead(this.db, scope, whole, evidenceOf, `(${kinds.join(" + ")})`),
          unreadable: () => ({
            changedFiles: asks("changed-files") ? unreadable(FILES_UNREADABLE_SQL) : 0,
            verification: asks("verification") ? unreadable(VERIFICATION_UNREADABLE_SQL) : 0,
          }),
        };
        // The text is compared in Node.js (`filterReportEvidence`), so only reading the period tells how much holds it.
        return evidenceQuery?.trim()
          ? { ...read, total: (first) => this.countEvidence(scope, evidenceOf, first) }
          : read;
      },
      pendingDecisions: () => this.decisions.pending(scope),
      startedEarlier: () => this.spanning((after) => startedEarlierSql(range, projectId, after)),
      continuedLater: () => this.spanning((after) => continuedLaterSql(range, projectId, after)),
      updatedInPeriod: () => this.spanning((after) => updatedInPeriodSql(range, projectId, after)),
      inProgress: () => ({
        page: (after) => {
          const { items, next } = this.walk(scope, after, SHORT_PAGE, "only");
          return { items: items.map(digestSpanningSession), next };
        },
        total: () => sumOfSessions(this.db, scope, "1", "in_progress"),
      }),
    };
  }

  private walk(scope: WalkedScope, after: SessionKey | undefined, limit: number, inProgress?: "only") {
    return this.sessions.listAfter(periodSessions(scope, inProgress), after, limit, scope.reads);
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
}
