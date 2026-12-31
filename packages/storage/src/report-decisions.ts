import type { DatabaseSync } from "node:sqlite";
import type { ReportDecisions, SessionDecisionRecord } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { rowsOf } from "./prepared-statements.js";
import { OPEN_DECISION_SQL } from "./query/attention-index-sql.js";
import { keyBoundsSql, mergeInKeyOrder } from "./query/keyset.js";
import type { SessionKeyRow } from "./query/keyset-specs.js";
import { byIdList, idListJson, perTrackedProject, TRACKED_PROJECT_IDS_SQL } from "./query/single-candidate.js";
import { LIVE_DECISION_SQL } from "./query/validity.js";
import {
  periodSessions,
  sessionsRead,
  SHORT_PAGE,
  STEP,
  type ListRead,
  type ReportListScope,
  type WalkedScope,
} from "./report-period-reads.js";
import { toDecision, type SessionDecisionRow } from "./session-decision-service.js";
import { SESSION_NOT_IN_PROGRESS_SQL, type SessionKey, type SessionRepository } from "./session-repository.js";

const WAITS_SQL = `(${OPEN_DECISION_SQL("d.")})`;
const DECIDED_SQL = `${LIVE_DECISION_SQL("d")} AND NOT ${WAITS_SQL}`;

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

/** The decisions of a period: apart from the report's other lists, for an Agent's report reads no other list. */
export class ReportDecisionReader {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly sessions: Pick<SessionRepository, "idsAfter">,
  ) {}

  /**
   * The decisions of the period, `limit` of them, newest work first: the lists `pendingDecisions` and
   * `decidedDecisions` together, which share no decision and leave none out. Each is in the order of its Sessions, so
   * the first `limit` of both hold the first `limit` of the two merged.
   */
  public newest(scope: ReportListScope, limit = Infinity): ReportDecisions {
    const pending = firstItems(this.pending(scope), limit);
    const decided = firstItems(this.decided({ ...scope, reads: { names: new Map() } }), limit);
    const completed = (decision: SessionDecisionRecord) => Date.parse(decision.sessionCompletedAt!);
    const items = [...pending.items, ...decided.items].sort((left, right) => completed(right) - completed(left));
    return { total: pending.total + decided.total, items: items.slice(0, limit) };
  }

  /** The ones that no longer wait. */
  public decided(scope: WalkedScope): ListRead<SessionDecisionRecord> {
    return sessionsRead(
      this.db,
      scope,
      (after) => this.sessions.idsAfter(periodSessions(scope), after, STEP, scope.reads),
      (sessions) =>
        this.decisionsOf(
          sessions.map(({ id }) => id),
          DECIDED_SQL,
        ),
      `(SELECT COUNT(*) FROM ${throughIndex("idx_session_decisions_session_position", "d")}
            WHERE d.session_id = s.id AND ${DECIDED_SQL})`,
    );
  }

  /**
   * Each project's Sessions with a decision that waits are a range of `idx_open_sessions_order` in the list's order, so
   * a page reads the Sessions it lists and one more per project, not the period.
   */
  public pending({ range, projectId }: ReportListScope): ListRead<SessionDecisionRecord> {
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
