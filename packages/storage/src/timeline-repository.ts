import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type {
  Completeness,
  ReportVerificationStatus,
  TimelineKnowledgeEvent,
  TimelineKnowledgeEventKind,
  TimelineLink,
  TimelineSession,
  TimelineTotals,
  DayBoundaries,
} from "@work-intelligence/core";
import { KEYSET_CURSOR_SHAPES, calendarDateIn, dayBoundaries } from "@work-intelligence/core";
import { dayBucketsJson } from "./query/calendar-range.js";
import { LIVE_FEEDBACK_SQL, LIVE_LINK_SQL } from "./query/validity.js";
import {
  finishKeyset,
  mergeInKeyOrder,
  planKeyset,
  readDatabaseId,
  type KeysetPlan,
  type KeysetRefusal,
  type KeysetRequest,
  type KeysetSpec,
} from "./query/keyset.js";

export interface TimelineOptions {
  projectIds: readonly string[];
  /** The project asked for, or "" for every tracked project: part of the cursor's filter. */
  scope: string;
  /** The range's days in the reading zone: the stream's bounds and the day buckets of the totals. */
  boundaries: DayBoundaries;
  cursor?: string;
  limit?: number;
}

export interface TimelineRows {
  sessions: TimelineSession[];
  knowledgeEvents: TimelineKnowledgeEvent[];
  links: TimelineLink[];
  completeness: Completeness;
  /** Only on the first page: they cover the whole range, not the page. */
  totals?: TimelineTotals;
}

/** Which list a stream row comes from. */
type Source = "s" | "r" | "f" | "c";

/**
 * The rank of a source in the key: within one instant a Session comes first, then superseded, feedback, created. A
 * replacement Knowledge item gives two events of one row and one time ("superseded" and "created"), so the rank is what
 * keeps `(at, source_rank, walk_seq)` unique. The SQL constant, the merge and the cursor all read it from here.
 */
const SOURCE_RANK: Readonly<Record<Source, number>> = { s: 3, r: 2, f: 1, c: 0 };

type StreamRow = {
  source: Source;
  source_rank: number;
  at: string;
  /** The ID of the row (a Session, a Knowledge item or a feedback row). */
  key: string;
  walk_seq: number;
  project_id: string;
  title: string;
  // Sessions.
  started_at?: string | null;
  status?: ReportVerificationStatus;
  gaps?: number;
  // Knowledge events.
  knowledge_id?: string;
  kind?: TimelineKnowledgeEventKind;
  session_id?: string | null;
  superseded_by?: string | null;
};

const STATUS = "COALESCE(json_extract(s.verification_json, '$.status'), 'not_supplied')";
const GAPS = "COALESCE(json_array_length(s.verification_json, '$.gaps'), 0)";
const TIMELINE_DEFAULT = 500;
const TIMELINE_MAX = 2_000;

/**
 * One spec per source with the same name, version and key kinds, so one cursor resumes every source: the key is
 * `(at, source_rank, walk_seq)`, newest first. A Session is keyed by its completion, a Knowledge event by when it
 * happened; `walk_seq` is the row's, unique within a source and, as one counter feeds every table, across sources.
 */
function streamSpec(atSql: string, source: Source, walkSql: string): KeysetSpec<StreamRow> {
  return {
    ...KEYSET_CURSOR_SHAPES.timeline,
    class: "display",
    columns: [
      { sql: atSql, direction: "desc", kind: "timestamp", read: (row) => row.at },
      { sql: String(SOURCE_RANK[source]), direction: "desc", kind: "integer", read: (row) => row.source_rank },
      { sql: walkSql, direction: "desc", kind: "integer", read: (row) => row.walk_seq },
    ],
    defaultLimit: TIMELINE_DEFAULT,
    maxLimit: TIMELINE_MAX,
  };
}

const SPECS = {
  s: streamSpec("s.completed_at", "s", "s.walk_seq"),
  r: streamSpec("replacement.created_at", "r", "replacement.walk_seq"),
  f: streamSpec("f.occurred_at", "f", "f.walk_seq"),
  c: streamSpec("k.created_at", "c", "k.walk_seq"),
} as const;
const SOURCES = ["s", "r", "f", "c"] as const;

/**
 * Each source of one project, in key order through its own index:
 * Sessions `idx_sessions_project_voided_completed`, created and superseded Knowledge `idx_knowledge_project_created_walk`
 * and `idx_knowledge_project_superseding`, feedback `idx_knowledge_feedback_project_occurred_walk`.
 */
function sourceSql(source: Source, plan: KeysetPlan): string {
  // The rank is a constant inside one source, so ordering by it would only cost a sort.
  const [at, , walk] = SPECS[source].columns;
  const orderBySql = `ORDER BY ${at.sql} DESC, ${walk!.sql} DESC`;
  const rank = SOURCE_RANK[source];
  switch (source) {
    case "s":
      return `SELECT 's' AS source, ${rank} AS source_rank, s.completed_at AS at, s.id AS key, s.walk_seq, s.project_id, s.title, s.started_at,
                ${STATUS} AS status,
                ${GAPS} AS gaps
              FROM sessions s
              WHERE s.project_id = ? AND s.voided_at IS NULL AND s.completed_at >= ?
                AND COALESCE(s.started_at, s.completed_at) < ? ${plan.whereSql} ${orderBySql} LIMIT ?`;
    case "c":
      return `SELECT 'c' AS source, ${rank} AS source_rank, k.created_at AS at, k.id AS key, k.walk_seq, k.project_id, k.title, k.id AS knowledge_id,
                'created' AS kind, k.session_id, NULL AS superseded_by
              FROM knowledge k
              WHERE k.project_id = ? AND k.created_at >= ? AND k.created_at < ? ${plan.whereSql} ${orderBySql} LIMIT ?`;
    case "f":
      return `SELECT 'f' AS source, ${rank} AS source_rank, f.occurred_at AS at, f.id AS key, f.walk_seq, f.project_id, k.title, k.id AS knowledge_id,
                CASE WHEN f.kind = 'contradicted' THEN 'contradicted' ELSE 'confirmed' END AS kind, f.session_id,
                NULL AS superseded_by
              FROM knowledge_feedback f CROSS JOIN knowledge k ON k.id = f.knowledge_id
              WHERE f.project_id = ? AND f.occurred_at >= ? AND f.occurred_at < ? AND ${LIVE_FEEDBACK_SQL("f")}
                ${plan.whereSql} ${orderBySql} LIMIT ?`;
    case "r":
      return `SELECT 'r' AS source, ${rank} AS source_rank, replacement.created_at AS at, replacement.id AS key,
                replacement.walk_seq, old.project_id, old.title,
                old.id AS knowledge_id, 'superseded' AS kind, NULL AS session_id, replacement.id AS superseded_by
              FROM knowledge replacement CROSS JOIN knowledge old ON old.id = replacement.supersedes_id
              WHERE replacement.project_id = ? AND replacement.supersedes_id IS NOT NULL
                AND replacement.created_at >= ? AND replacement.created_at < ? ${plan.whereSql} ${orderBySql} LIMIT ?`;
  }
}

/** The stream's order, newest first: every key value is an integer or a canonical (ASCII) instant. */
function compareStream(a: StreamRow, b: StreamRow): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  if (a.source_rank !== b.source_rank) return b.source_rank - a.source_rank;
  return b.walk_seq - a.walk_seq;
}

function toSession(row: StreamRow): TimelineSession {
  return {
    id: row.key,
    projectId: row.project_id,
    title: row.title,
    ...(row.started_at && row.started_at < row.at ? { startedAt: row.started_at } : {}),
    completedAt: row.at,
    verificationStatus: row.status!,
    ...(row.status === "passed" && (row.gaps ?? 0) > 0 ? { partiallyVerified: true as const } : {}),
  };
}

function toEvent(row: StreamRow): TimelineKnowledgeEvent {
  return {
    knowledgeId: row.knowledge_id!,
    projectId: row.project_id,
    title: row.title,
    kind: row.kind!,
    at: row.at,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    ...(row.superseded_by ? { supersededById: row.superseded_by } : {}),
  };
}

export class TimelineRepository {
  public constructor(private readonly db: DatabaseSync) {}

  /**
   * One page of the merged stream of Sessions and Knowledge events in the range, newest first. Every source of every
   * project is walked through its own index and merged lazily, so a page reads the page, its look-ahead row and one
   * head row per source and project, not the range.
   */
  public timeline(options: TimelineOptions): TimelineRows | KeysetRefusal {
    const { boundaries } = options;
    const start = boundaries.days[0]!.start;
    const end = boundaries.end;
    const scope = { databaseId: readDatabaseId(this.db) };
    const request: KeysetRequest = {
      cursor: options.cursor,
      limit: options.limit,
      filter: {
        projectId: options.scope,
        from: boundaries.days[0]!.date,
        to: boundaries.days.at(-1)!.date,
        timeZone: boundaries.timeZone,
      },
    };
    const plans: KeysetPlan[] = [];
    for (const source of SOURCES) {
      const plan = planKeyset(SPECS[source], request, scope);
      if ("outcome" in plan) return plan;
      plans.push(plan);
    }
    // One statement per source and project, each walking its index; the merge pulls only the rows the page takes.
    const partitions = SOURCES.flatMap((source, index) =>
      options.projectIds.map((projectId) => {
        const plan = plans[index]!;
        const parameters: SQLInputValue[] = [projectId, start, end, ...plan.whereParameters, plan.fetchLimit];
        return this.db.prepare(sourceSql(source, plan)).iterate(...parameters) as Iterator<StreamRow>;
      }),
    );
    const readPlan = plans[0]!;
    const rows = mergeInKeyOrder(partitions, compareStream, readPlan.fetchLimit);
    const page = finishKeyset(SPECS.s, readPlan, rows, request, scope);
    const sessions = page.items.filter((row) => row.source === "s").map(toSession);
    const knowledgeEvents = page.items.filter((row) => row.source !== "s").map(toEvent);
    return {
      sessions,
      knowledgeEvents,
      links: this.links(sessions, options.projectIds, start, end),
      completeness: page.completeness,
      ...(options.cursor === undefined ? { totals: this.totals(options) } : {}),
    };
  }

  /**
   * Live links with one end on this page and the other a Session of the same range, so links that cross pages are
   * listed once the earlier page is loaded too; a reader keeps those whose both ends it holds.
   */
  private links(
    sessions: readonly TimelineSession[],
    projectIds: readonly string[],
    start: string,
    end: string,
  ): TimelineLink[] {
    if (sessions.length === 0) return [];
    const page = JSON.stringify(sessions.map((session) => session.id));
    const inRange = `SELECT s.id FROM sessions s
      WHERE s.voided_at IS NULL AND s.project_id IN (SELECT value FROM json_each(?))
        AND s.completed_at >= ? AND COALESCE(s.started_at, s.completed_at) < ?`;
    const projects = JSON.stringify(projectIds);
    const rows = this.db
      .prepare(
        `SELECT l.session_id, l.related_session_id, l.relation FROM session_links l
         WHERE ${LIVE_LINK_SQL("l")} AND l.session_id IN (SELECT value FROM json_each(?))
           AND l.related_session_id IN (${inRange})
         UNION
         SELECT l.session_id, l.related_session_id, l.relation FROM session_links l
         WHERE ${LIVE_LINK_SQL("l")} AND l.related_session_id IN (SELECT value FROM json_each(?))
           AND l.session_id IN (${inRange})`,
      )
      .all(page, projects, start, end, page, projects, start, end) as Array<{
      session_id: string;
      related_session_id: string;
      relation: TimelineLink["relation"];
    }>;
    return rows.map((row) => ({
      sessionId: row.session_id,
      relatedSessionId: row.related_session_id,
      relation: row.relation,
    }));
  }

  /**
   * Counts over the whole range in SQL, never from listed rows. A Session counts on the day it completed in the reading
   * zone; one that started in the range and completed after it extends the day buckets to its completion day, as the
   * stream lists it. Each day bucket is a range read between two day starts. The schema caps the range at 366 days;
   * the extension past it is bounded by how long a Session of the range ran, and a day costs one `Intl` call.
   */
  private totals(options: TimelineOptions): TimelineTotals {
    const { boundaries } = options;
    const start = boundaries.days[0]!.start;
    const end = boundaries.end;
    const projects = JSON.stringify(options.projectIds);
    const inRange = `s.project_id IN (SELECT value FROM json_each(?1)) AND s.voided_at IS NULL
      AND s.completed_at >= ?2 AND COALESCE(s.started_at, s.completed_at) < ?3`;
    const latest = (
      this.db
        .prepare(`SELECT MAX(s.completed_at) AS at FROM sessions s WHERE ${inRange}`)
        .get(projects, start, end) as {
        at: string | null;
      }
    ).at;
    const lastDate = boundaries.days.at(-1)!.date;
    const latestDate = latest && latest >= end ? calendarDateIn(boundaries.timeZone, latest) : lastDate;
    const buckets =
      latestDate > lastDate ? dayBoundaries(boundaries.timeZone, boundaries.days[0]!.date, latestDate)! : boundaries;
    const days = this.db
      .prepare(
        `SELECT day.value ->> 0 AS date, COUNT(*) AS sessions, SUM(${STATUS} = 'passed') AS passed,
                  SUM(${STATUS} = 'failed') AS failed, SUM(${STATUS} = 'passed' AND ${GAPS} > 0) AS partial
           FROM json_each(?4) day
           CROSS JOIN sessions s ON ${inRange}
             AND s.completed_at >= day.value ->> 1 AND s.completed_at < day.value ->> 2
           GROUP BY day.key ORDER BY day.key`,
      )
      .all(projects, start, end, dayBucketsJson(buckets)) as Array<{
      date: string;
      sessions: number;
      passed: number;
      failed: number;
      partial: number;
    }>;
    const count = (sql: string) => (this.db.prepare(sql).get(projects, start, end) as { total: number }).total;
    const feedback = this.db
      .prepare(
        `SELECT SUM(f.kind = 'contradicted') AS contradicted, SUM(f.kind <> 'contradicted') AS confirmed
         FROM knowledge_feedback f
         WHERE f.project_id IN (SELECT value FROM json_each(?)) AND f.occurred_at >= ? AND f.occurred_at < ?
           AND ${LIVE_FEEDBACK_SQL("f")} AND EXISTS (SELECT 1 FROM knowledge k WHERE k.id = f.knowledge_id)`,
      )
      .get(projects, start, end) as { contradicted: number | null; confirmed: number | null };
    const createdBySession = (
      this.db
        .prepare(
          `SELECT k.session_id, COUNT(*) AS created FROM knowledge k
           WHERE k.project_id IN (SELECT value FROM json_each(?)) AND k.created_at >= ? AND k.created_at < ?
             AND k.session_id IS NOT NULL
           GROUP BY k.session_id ORDER BY k.session_id`,
        )
        .all(projects, start, end) as Array<{ session_id: string; created: number }>
    ).map((row) => ({ sessionId: row.session_id, created: row.created }));
    return {
      days,
      knowledgeEvents: {
        created: count(
          `SELECT COUNT(*) AS total FROM knowledge k
           WHERE k.project_id IN (SELECT value FROM json_each(?)) AND k.created_at >= ? AND k.created_at < ?`,
        ),
        confirmed: feedback.confirmed ?? 0,
        contradicted: feedback.contradicted ?? 0,
        superseded: count(
          `SELECT COUNT(*) AS total FROM knowledge replacement JOIN knowledge old ON old.id = replacement.supersedes_id
           WHERE replacement.project_id IN (SELECT value FROM json_each(?)) AND replacement.supersedes_id IS NOT NULL
             AND replacement.created_at >= ? AND replacement.created_at < ?`,
        ),
      },
      createdBySession,
    };
  }
}
