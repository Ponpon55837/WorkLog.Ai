/*
 * The active Knowledge of tracked projects that needs a person: a contradiction stands against it, or later work changed
 * what it covers. The contradictions are read from the reports themselves; the later work from `knowledge_waiting`, and
 * only while that may be told, so an answer that lacks some never lists a guess (`pending` says why).
 */
import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeRecord, KnowledgeReview, PendingCompleteness } from "@work-intelligence/core";
import type { ReminderFacts } from "./attention-facts.js";
import { throughIndex } from "./database-schema.js";
import {
  DOUBTED_AT_SQL,
  IN_DOUBT_SQL,
  KNOWLEDGE_ANSWERS_SQL,
  STANDING_CONTRADICTIONS_SQL,
} from "./knowledge-feedback.js";
import {
  hasKnowledgeWithAppliesTo,
  laterChanges,
  readStaleness,
  readStalenessAsKept,
  STALE_SQL,
  type StalenessState,
} from "./knowledge-staleness.js";
import {
  byIdList,
  idListJson,
  leadingProjectNumbers,
  perTrackedProject,
  PROJECT_NAME_SQL,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";
import { compareSqlText } from "./sql-text-order.js";
import { parseJson, parseStoredObject } from "./stored-json.js";

export type InDoubtKnowledge = Pick<
  KnowledgeRecord,
  "id" | "projectId" | "projectName" | "title" | "updatedAt" | "appliesTo" | "review"
> & {
  /** The newest later Session that changed what it covers, when one did. */
  newestChange?: { sessionId: string; completedAt: string };
};

export interface InDoubtResult {
  items: InDoubtKnowledge[];
  /** The active Knowledge there is. */
  available: number;
  pending?: PendingCompleteness;
}

/** A Knowledge a contradiction stands against, at the time of the latest one. */
export type DoubtedKnowledge = { id: string; projectId: string; at: string; seq: number };

interface InDoubtRow {
  id: string;
  project_id: string;
  project_name: string | null;
  title: string;
  updated_at: string;
  applies_to_json: string | null;
  review_json: string | null;
  latest_session_id: string | null;
  latest_at: number | null;
}

function toInDoubt(row: InDoubtRow): InDoubtKnowledge {
  const review = parseStoredObject<KnowledgeReview>(row.review_json);
  return {
    id: row.id,
    projectId: row.project_id,
    ...(row.project_name === null ? {} : { projectName: row.project_name }),
    title: row.title,
    updatedAt: row.updated_at,
    appliesTo: parseJson<string[]>(row.applies_to_json, []),
    ...(review ? { review } : {}),
    ...(row.latest_session_id === null
      ? {}
      : {
          newestChange: { sessionId: row.latest_session_id, completedAt: new Date(row.latest_at!).toISOString() },
        }),
  };
}

function pendingOf({ pending }: StalenessState): { pending?: PendingCompleteness } {
  return pending ? { pending } : {};
}

function changeText({ newestChange }: InDoubtKnowledge): string | undefined {
  return newestChange && `${newestChange.sessionId}@${newestChange.completedAt}`;
}

export class KnowledgeDoubtReader {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly readOnly: boolean,
  ) {}

  /** Of one tracked project, or of every one; the oldest Knowledge first. */
  public inDoubt(projectId?: string): InDoubtResult {
    return this.read(projectId, (state) => {
      const ids = [...this.doubted(projectId).map(({ id }) => id), ...(state.told ? this.stale(projectId) : [])];
      const { available } = this.db
        .prepare(
          `SELECT COUNT(*) AS available
           FROM ${perTrackedProject("idx_knowledge_project_status_updated_walk", "k", projectId !== undefined)}
             AND k.status = 'active'`,
        )
        .get(...(projectId === undefined ? [] : [projectId])) as { available: number };
      // Without one there is nothing that could be missing.
      const pending = state.pending && hasKnowledgeWithAppliesTo(this.db, projectId) ? pendingOf(state) : {};
      return { items: this.rows(ids, state), available, ...pending };
    });
  }

  /** One Knowledge: no item when it is not in doubt, or when `pending` says that cannot be told. */
  public inDoubtOf(projectId: string, id: string): { item?: InDoubtKnowledge; pending?: PendingCompleteness } {
    return this.read(projectId, (state) => {
      const item = this.rows([id], state).find((found) => found.projectId === projectId);
      return {
        ...(item?.review || item?.newestChange ? { item } : {}),
        ...(item && item.appliesTo.length > 0 ? pendingOf(state) : {}),
      };
    });
  }

  /** The active Knowledge among `ids`, for a caller whose transaction has the snapshot, after its own try to catch up. */
  public itemsOf(ids: readonly string[]): InDoubtKnowledge[] {
    return ids.length === 0 ? [] : readStalenessAsKept(this.db, "tracked", (state) => this.rows(ids, state));
  }

  private read<T>(projectId: string | undefined, read: (state: StalenessState) => T): T {
    return readStaleness(this.db, projectId === undefined ? "tracked" : [projectId], this.readOnly, read);
  }

  /** Every Knowledge with a report against it, each checked once: the reports against are few. */
  public doubted(projectId?: string): DoubtedKnowledge[] {
    return this.db
      .prepare(
        `SELECT k.id, k.project_id AS projectId, ${DOUBTED_AT_SQL("k")} AS at, k.walk_seq AS seq FROM (SELECT DISTINCT f.knowledge_id AS id
           FROM ${throughIndex("idx_knowledge_feedback_against", "f")}
           WHERE f.kind = 'contradicted' AND f.reversed_at IS NULL) AS reported
         CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = reported.id
         WHERE k.status = 'active' ${projectId === undefined ? "" : "AND k.project_id = ?"}
           AND ${TRACKED_PROJECT_SQL("k")} AND ${IN_DOUBT_SQL("k")}`,
      )
      .all(...(projectId === undefined ? [] : [projectId])) as DoubtedKnowledge[];
  }

  private stale(projectId: string | undefined): string[] {
    const rows = this.db
      .prepare(
        `SELECT w.knowledge_id AS id
         FROM ${leadingProjectNumbers("tracked", projectId !== undefined)}
         CROSS JOIN ${throughIndex("idx_knowledge_waiting_reason", "w")} ON w.project = lead.walk_seq AND w.reason = 2`,
      )
      .all(...(projectId === undefined ? [] : [projectId])) as Array<{ id: string }>;
    return rows.map(({ id }) => id);
  }

  private rows(ids: readonly string[], { told }: StalenessState): InDoubtKnowledge[] {
    if (ids.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT k.id, k.project_id, ${PROJECT_NAME_SQL("k")} AS project_name, k.title, k.updated_at, k.applies_to_json,
           ${KNOWLEDGE_ANSWERS_SQL("k")}, s.id AS latest_session_id, w.latest_at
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
   * What each reminder is compared by: the record's text and scope, the Sessions whose contradiction stands and every
   * later one that changed its files. A review and staleness are one set, so an answered part is never news.
   */
  public reminderFacts(items: readonly InDoubtKnowledge[]): Map<string, ReminderFacts> {
    if (items.length === 0) return new Map();
    const list = items.map((item) => item.id);
    const projects = [...new Set(items.map((item) => item.projectId))];
    return readStaleness(this.db, projects, this.readOnly, ({ pending, told }) => {
      const later = told ? laterChanges(this.db, list) : new Map<string, never>();
      const bodies = new Map(
        (
          this.db
            .prepare(`SELECT k.id, k.body FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`)
            .all(idListJson(list)) as Array<{ id: string; body: string }>
        ).map(({ id, body }) => [id, body]),
      );
      const conflicts = this.standingContradictions(items);
      return new Map(
        items.map((item) => [
          item.id,
          {
            ...(pending && item.appliesTo.length > 0 ? { undetermined: 1 } : {}),
            own: [item.title, bodies.get(item.id) ?? "", [...new Set(item.appliesTo)].sort(compareSqlText)],
            related: [
              ...(conflicts.get(item.id) ?? []).map((id) => `conflict:${id}`),
              ...(later.get(item.id) ?? []).map(({ id, completedAt }) => `changed:${id}@${completedAt}`),
            ],
          },
        ]),
      );
    });
  }
}
