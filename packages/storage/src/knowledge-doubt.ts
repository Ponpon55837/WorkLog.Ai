/*
 * The active Knowledge of tracked projects that needs a person: it is in doubt by itself (`knowledge-feedback.ts`), or later
 * work changed what it covers. The first is read from the facts themselves; the later work from `knowledge_waiting`, and
 * only while that may be told, so an answer that lacks some never lists a guess (`pending` says why).
 */
import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeRecord, PendingCompleteness, UndeterminedCount } from "@work-intelligence/core";
import type { ReminderFacts } from "./attention-facts.js";
import { throughIndex } from "./database-schema.js";
import {
  DOUBTED_AT_SQL,
  IN_DOUBT_SQL,
  KNOWLEDGE_DOUBT_SQL,
  knowledgeDoubtOf,
  STANDING_CONTRADICTIONS_SQL,
  type KnowledgeDoubtRow,
} from "./knowledge-feedback.js";
import {
  hasKnowledgeWithAppliesTo,
  laterSessions,
  readStaleness,
  STALE_SQL,
  stalenessOnce,
  type LaterSessions,
  type StalenessOnce,
  type StalenessState,
} from "./knowledge-staleness.js";
import { countUndetermined } from "./knowledge-undetermined.js";
import { isIndexUnreadable } from "./projector/read-gate.js";
import {
  byIdList,
  idListJson,
  leadingProjectNumbers,
  perTrackedProject,
  PROJECT_NAME_SQL,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";
import { compareSqlText } from "./sql-text-order.js";
import { joinMarks, readFields } from "./stored-fields.js";

export type InDoubtKnowledge = Pick<
  KnowledgeRecord,
  "id" | "projectId" | "projectName" | "title" | "updatedAt" | "appliesTo" | "review" | "unreadable"
> & {
  /** The newest later Session that changed what it covers, when one did. */
  newestChange?: { sessionId: string; completedAt: string };
};

/** What was read in one snapshot, and why some of the later work may be missing from it. */
export interface DoubtRead<T> {
  answer: T;
  pending?: PendingCompleteness;
}

/** A Knowledge in doubt by itself, whatever later work did (`IN_DOUBT_SQL`), at the time of `review.at`. */
export type DoubtedKnowledge = { id: string; projectId: string; at: string; seq: number };

interface InDoubtRow extends KnowledgeDoubtRow {
  id: string;
  project_id: string;
  project_name: string | null;
  title: string;
  updated_at: string;
  applies_to_json: string | null;
  latest_session_id: string | null;
  latest_at: number | null;
}

/**
 * The active Knowledge of tracked projects in doubt by itself, as `k`: each with a report against it or from a voided
 * Session, checked once however many of these it has. Both are few. Ends in a WHERE clause.
 */
const DOUBTED_SQL = `FROM (SELECT f.knowledge_id AS id
     FROM ${throughIndex("idx_knowledge_feedback_against", "f")}
     WHERE f.kind = 'contradicted' AND f.reversed_at IS NULL
     UNION
     SELECT own.id FROM ${perTrackedProject("idx_sessions_project_voided_walk", "voided")} AND voided.voided_at IS NOT NULL
     CROSS JOIN ${throughIndex("idx_knowledge_session_active", "own")}
       ON own.session_id = voided.id AND own.status = 'active') AS reported
   CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = reported.id
   WHERE k.status = 'active' AND ${TRACKED_PROJECT_SQL("k")} AND ${IN_DOUBT_SQL("k")}`;

/** The rows of `knowledge_waiting` (`w`) only later work put in doubt, which the projection holds for active Knowledge. */
const STALE_REASON_SQL = "w.reason = 2";

const OVERTURNED = throughIndex("idx_agent_review_items_overturned", "i");
const WAITING = throughIndex("sqlite_autoindex_knowledge_waiting_1", "w");

/**
 * How many Knowledge of each tracked project are in doubt and not overturned, as rows (`project_id`, `count`) to add up:
 * |stale| - |stale and overturned| + |doubted and not overturned|. No Knowledge is in both sets while later work may
 * be told: a row is stale only when nothing else puts it in doubt, every change of the reports and of the sources is
 * applied by then, and a Knowledge passed over keeps no earlier row. The stale are counted in their index alone; only what
 * a person overturned, a report contradicts or a voided Session leaves behind, all few, is looked up. `?1` is 1 when later work may be told, else 0.
 */
export const IN_DOUBT_COUNTS_SQL = `
  SELECT lead.id AS project_id, COUNT(*) AS count FROM ${leadingProjectNumbers("tracked", false)}
    CROSS JOIN ${throughIndex("idx_knowledge_waiting_reason", "w")} ON w.project = lead.walk_seq AND ${STALE_REASON_SQL}
    WHERE ?1 GROUP BY lead.id
  UNION ALL
  SELECT i.project_id, -COUNT(DISTINCT i.item_id) FROM ${OVERTURNED}
    CROSS JOIN ${WAITING} ON w.knowledge_id = i.item_id
    CROSS JOIN ${throughIndex("ux_projects_walk_seq", "p")} ON p.walk_seq = w.project
    WHERE ?1 AND i.item_kind = 'knowledge' AND i.overturned_at IS NOT NULL AND ${STALE_REASON_SQL}
      AND p.id = +i.project_id AND p.status = 'tracked' GROUP BY i.project_id
  UNION ALL
  SELECT k.project_id, COUNT(*) ${DOUBTED_SQL}
      AND NOT EXISTS (SELECT 1 FROM ${OVERTURNED} WHERE i.project_id = k.project_id AND i.item_kind = 'knowledge'
        AND i.item_id = k.id AND i.overturned_at IS NOT NULL)
    GROUP BY k.project_id`;

const NONE_LATER: LaterSessions = { sessions: new Map(), of: new Map() };

function toInDoubt(row: InDoubtRow): InDoubtKnowledge {
  const { review, ...doubtMarks } = knowledgeDoubtOf(row);
  const { values, marks } = readFields("knowledge", row, ["appliesTo"]);
  return {
    id: row.id,
    projectId: row.project_id,
    ...(row.project_name === null ? {} : { projectName: row.project_name }),
    title: row.title,
    updatedAt: row.updated_at,
    appliesTo: values.appliesTo ?? [],
    ...joinMarks(marks, doubtMarks),
    ...(review ? { review } : {}),
    ...(row.latest_session_id === null
      ? {}
      : {
          newestChange: { sessionId: row.latest_session_id, completedAt: new Date(row.latest_at!).toISOString() },
        }),
  };
}

function changeText({ newestChange }: InDoubtKnowledge): string | undefined {
  return newestChange && `${newestChange.sessionId}@${newestChange.completedAt}`;
}

export class KnowledgeDoubtReader {
  public constructor(private readonly db: DatabaseSync) {}

  /**
   * The ids of those of one tracked project, or of every one, in no order. `staleness` is the state of those projects in the
   * caller's snapshot.
   */
  public inDoubt(projectId?: string, staleness?: StalenessOnce): DoubtRead<string[]> {
    const read = (told: boolean) => [
      ...this.doubtedRows<{ id: string }>("k.id", projectId).map(({ id }) => id),
      ...(told ? this.stale(projectId) : []),
    ];
    return staleness ? this.doubtIn(staleness(), projectId, read) : this.readDoubt(projectId, read);
  }

  /** `read` runs in one snapshot, given whether later work may be told in it (`StalenessState.told`). */
  public readDoubt<T>(projectId: string | undefined, read: (told: boolean) => T): DoubtRead<T> {
    return readStaleness(this.db, projectId === undefined ? "tracked" : [projectId], (state) =>
      this.doubtIn(state, projectId, read),
    );
  }

  /**
   * The active Knowledge among `ids`, for a caller whose transaction has the snapshot, after its own try to catch up.
   * `staleness` is that of every tracked project.
   */
  public itemsOf(ids: readonly string[], staleness = stalenessOnce(this.db, "tracked")): InDoubtKnowledge[] {
    return ids.length === 0 ? [] : this.rows(ids, staleness());
  }

  /** Every Knowledge in doubt by itself, of one tracked project or of every one. */
  public doubted(projectId?: string): DoubtedKnowledge[] {
    return this.doubtedRows(
      `k.id, k.project_id AS projectId, ${DOUBTED_AT_SQL("k")} AS at, k.walk_seq AS seq`,
      projectId,
    );
  }

  private doubtedRows<Row>(columns: string, projectId?: string): Row[] {
    return this.db
      .prepare(`SELECT ${columns} ${DOUBTED_SQL} ${projectId === undefined ? "" : "AND k.project_id = ?"}`)
      .all(...(projectId === undefined ? [] : [projectId])) as Row[];
  }

  private doubtIn<T>(
    { told, pending }: StalenessState,
    projectId: string | undefined,
    read: (told: boolean) => T,
  ): DoubtRead<T> {
    return {
      answer: read(told),
      // Without one there is nothing that could be missing.
      ...(pending && hasKnowledgeWithAppliesTo(this.db, projectId) ? { pending } : {}),
    };
  }

  private stale(projectId: string | undefined): string[] {
    const rows = this.db
      .prepare(
        `SELECT w.knowledge_id AS id
         FROM ${leadingProjectNumbers("tracked", projectId !== undefined)}
         CROSS JOIN ${throughIndex("idx_knowledge_waiting_reason", "w")} ON w.project = lead.walk_seq AND ${STALE_REASON_SQL}`,
      )
      .all(...(projectId === undefined ? [] : [projectId])) as Array<{ id: string }>;
    return rows.map(({ id }) => id);
  }

  private rows(ids: readonly string[], { told }: StalenessState): InDoubtKnowledge[] {
    if (ids.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT k.id, k.project_id, ${PROJECT_NAME_SQL("k")} AS project_name, k.title, k.updated_at, k.applies_to_json,
           ${KNOWLEDGE_DOUBT_SQL("k")}, s.id AS latest_session_id, w.latest_at
         FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         LEFT JOIN ${throughIndex("sqlite_autoindex_knowledge_waiting_1", "w")}
           ON w.knowledge_id = k.id AND ${STALE_SQL} AND ?
         LEFT JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = w.latest_walk_seq
         WHERE k.status = 'active' AND ${TRACKED_PROJECT_SQL("k")}
         ORDER BY k.created_at, k.id`,
      )
      .all(idListJson(ids), told ? 1 : 0) as unknown as InDoubtRow[];
    return rows.map(toInDoubt);
  }

  /** What each reminder names its later Sessions by: one text per Session, whatever the number of reminders about it. */
  private laterRecords({ sessions, of }: LaterSessions): Map<string, string[]> {
    const named = new Map([...sessions].map(([seq, { id, completedAt }]) => [seq, `changed:${id}@${completedAt}`]));
    return new Map([...of].map(([id, seqs]) => [id, [...seqs].map((seq) => named.get(seq)!)]));
  }

  /** The Sessions whose contradiction of each reviewed record stands, by record. */
  private standingContradictions(items: readonly InDoubtKnowledge[]): Map<string, string[]> {
    const reviewed = items.filter((item) => item.review);
    if (reviewed.length === 0) return new Map();
    const rows = this.db
      .prepare(
        `SELECT k.id, (SELECT json_group_array(standing.session_id) ${STANDING_CONTRADICTIONS_SQL("k")}) AS sessions
         FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`,
      )
      .all(idListJson(reviewed.map((item) => item.id))) as Array<{ id: string; sessions: string }>;
    return new Map(rows.map(({ id, sessions }) => [id, (JSON.parse(sessions) as string[]).sort(compareSqlText)]));
  }

  /** How many Sessions nobody can tell are about each reminder: 0 or absent for none. One without paths has none. */
  private undetermined(
    items: readonly InDoubtKnowledge[],
    pending: PendingCompleteness | undefined,
    { later, conflicts }: { later: LaterSessions; conflicts: ReadonlyMap<string, readonly string[]> },
  ): ReadonlyMap<string, UndeterminedCount> {
    const about = items.filter((item) => item.appliesTo.length > 0);
    if (!pending || about.length === 0) return new Map();
    if (isIndexUnreadable(pending)) return new Map(about.map(({ id }) => [id, "pending"]));
    return countUndetermined(
      this.db,
      about.map(({ id, projectId }) => ({
        id,
        projectId,
        later: later.of.get(id) ?? [],
        conflicts: conflicts.get(id) ?? [],
      })),
    );
  }

  /**
   * What the check that nothing changed before a choice arrived is made of, for each reminder: what the list already
   * holds of the record and the contradictions that stand. No text is read.
   */
  public reminderStates(items: readonly InDoubtKnowledge[]): Map<string, unknown> {
    const conflicts = this.standingContradictions(items);
    return new Map(
      items.map((item) => [
        item.id,
        [item.title, item.updatedAt, item.appliesTo, item.review, changeText(item), conflicts.get(item.id)],
      ]),
    );
  }

  /**
   * What each reminder is compared by: the record's text and scope, the Sessions whose contradiction stands, the voided
   * one that leaves it without support and every later one that changed its files. A review and staleness are one set, so an answered part is never news.
   */
  public reminderFacts(items: readonly InDoubtKnowledge[]): Map<string, ReminderFacts> {
    if (items.length === 0) return new Map();
    const list = items.map((item) => item.id);
    const projects = [...new Set(items.map((item) => item.projectId))];
    return readStaleness(this.db, projects, ({ pending, told }) => {
      const later = told ? laterSessions(this.db, list) : NONE_LATER;
      const changed = this.laterRecords(later);
      const bodies = new Map(
        (
          this.db
            .prepare(`SELECT k.id, k.body FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`)
            .all(idListJson(list)) as Array<{ id: string; body: string }>
        ).map(({ id, body }) => [id, body]),
      );
      const conflicts = this.standingContradictions(items);
      const undetermined = this.undetermined(items, pending, { later, conflicts });
      return new Map(
        items.map((item) => [
          item.id,
          {
            ...(undetermined.get(item.id) ? { undetermined: undetermined.get(item.id) } : {}),
            own: [item.title, bodies.get(item.id) ?? "", [...new Set(item.appliesTo)].sort(compareSqlText)],
            related: [
              ...(conflicts.get(item.id) ?? []).map((id) => `conflict:${id}`),
              ...(item.review?.reason === "source_voided" ? [`source_voided:${item.review.sessionId}`] : []),
              ...(changed.get(item.id) ?? []),
            ],
          },
        ]),
      );
    });
  }
}
