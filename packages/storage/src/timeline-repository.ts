import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type {
  ClosedCalendarRange,
  Completeness,
  SessionVerificationFilter,
  TimelineKnowledgeEvent,
  TimelineKnowledgeEventKind,
  TimelineLink,
  TimelineSession,
  TimelineSessionCounts,
  TimelineTotals,
  PartialReason,
} from "@work-intelligence/core";
import { COMPLETE, KEYSET_CURSOR_SHAPES, calendarRangeDays } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import type { CursorValue } from "./query/cursor-codec.js";
import { dayBucketSql, dayBucketsJson } from "./query/calendar-range.js";
import {
  clampLimit,
  keyBoundsSql,
  mergeInKeyOrder,
  keysetScope,
  readKeysetCursor,
  resumeCursor,
  type KeyColumnSql,
  type KeysetQuery,
  type KeysetRefusal,
  type KeysetScope,
  type KeysetSpec,
} from "./query/keyset.js";
import { withPageAnchors, type PageAnchors } from "./query/page-anchors.js";
import {
  LINK_CANDIDATE_METER,
  anchoredLinkCandidates,
  readBounded,
  type AnchoredLinkCandidate,
  type AnchoredLinks,
  type ReadMeter,
} from "./query/link-candidates.js";
import { LENGTH_CLASS_SQL, LONG_SESSION_SQL } from "./query/session-index-sql.js";
import {
  LIVE_FEEDBACK_SQL,
  SESSION_VERIFICATION_SQL,
  STARTED_BEFORE_SQL,
  effectiveStart,
  longSessionWindows,
} from "./query/validity.js";
import { runReadTransaction } from "./sqlite-transaction.js";

export interface TimelineOptions {
  projectIds: readonly string[];
  /** The project asked for, or "" for every tracked project: part of the cursor's filter. */
  scope: string;
  /** The range in the reading zone: the stream's bounds and the day buckets of the totals. */
  range: ClosedCalendarRange;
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

/** A Knowledge item with the given id exists, found by its primary key. */
const KNOWLEDGE_EXISTS_SQL = (id: string) =>
  `SELECT 1 FROM ${throughIndex("sqlite_autoindex_knowledge_1", "existing")} WHERE existing.id = ${id}`;
/** A project's live Sessions by completion, through the index every timeline read of them names. */
const LIVE_BY_COMPLETION = "idx_sessions_project_voided_completed" as const;
const SESSIONS_BY_COMPLETION = throughIndex(LIVE_BY_COMPLETION, "s");

/** Which list a stream row comes from. */
type Source = "s" | KnowledgeSource;
type KnowledgeSource = "r" | "f" | "c";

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
  verification?: SessionVerificationFilter;
  // Knowledge events.
  knowledge_id?: string;
  kind?: TimelineKnowledgeEventKind;
  session_id?: string | null;
  superseded_by?: string | null;
};

/**
 * A place in the page stream: a stream row's key with `sub` 0, or a link row's, which is the key of the Session it
 * follows with the link's `walk_seq` as `sub`. A Session's link rows come after it in its links' walk order.
 */
type Position = { at: string; source_rank: number; walk_seq: number; sub: number };

/** A row of the page: a stream row, or a link row listed under the Session it follows. */
type PageRow = { type: "stream"; row: StreamRow } | { type: "link"; link: TimelineLink };

/** A Session of the stream whose link rows are read: its key and ID. */
type Anchor = { id: string; at: string; walk_seq: number };

const TIMELINE_DEFAULT = 500;
const TIMELINE_MAX = 2_000;

/**
 * The page stream's key, newest first: `(at, source_rank, walk_seq)` of the stream row, then `sub` ascending. A Session
 * is keyed by its completion, a Knowledge event by when it happened; `walk_seq` is the row's, unique within a source
 * and, as one counter feeds every table, across sources. One cursor resumes every source and a Session's link rows.
 */
const TIMELINE_STREAM: KeysetSpec<Position> = {
  ...KEYSET_CURSOR_SHAPES.timeline,
  class: "display",
  columns: [
    { sql: "at", direction: "desc", kind: "timestamp", read: (position) => position.at },
    { sql: "source_rank", direction: "desc", kind: "integer", read: (position) => position.source_rank },
    { sql: "walk_seq", direction: "desc", kind: "integer", read: (position) => position.walk_seq },
    { sql: "sub", direction: "asc", kind: "integer", read: (position) => position.sub },
  ],
  defaultLimit: TIMELINE_DEFAULT,
  maxLimit: TIMELINE_MAX,
};

/** The time and `walk_seq` columns of each source, which with its rank make its part of the key. */
const SOURCE_KEY: Readonly<Record<Source, { at: string; walk: string }>> = {
  s: { at: "s.completed_at", walk: "s.walk_seq" },
  r: { at: "replacement.created_at", walk: "replacement.walk_seq" },
  f: { at: "f.occurred_at", walk: "f.walk_seq" },
  c: { at: "k.created_at", walk: "k.walk_seq" },
};
const KNOWLEDGE_SOURCES = ["r", "f", "c"] as const;

/** A source's part of the stream key: its time, its rank (the same on every row) and its `walk_seq`. */
function sourceKey(source: Source): [KeyColumnSql, ...KeyColumnSql[]] {
  const { at, walk } = SOURCE_KEY[source];
  return [
    { sql: at, direction: "desc", kind: "timestamp" },
    { constant: SOURCE_RANK[source], direction: "desc", kind: "integer" },
    { sql: walk, direction: "desc", kind: "integer" },
  ];
}

const SESSION_ROW_SQL = `SELECT 's' AS source, ${SOURCE_RANK.s} AS source_rank, s.completed_at AS at, s.id AS key, s.walk_seq, s.project_id, s.title, s.started_at,
                ${SESSION_VERIFICATION_SQL("s")} AS verification`;

/**
 * The Sessions that overlap the period `[start, end)`, those that completed from `start` on and started before `end`,
 * as index walks. With `E = end`, `T` one day and `K` the top length class, that set is
 *
 *   { start <= c < E + T, s < E }  ∪  U(k = 0..K) { class k, E + T <= c < E + 2^(k+1) T, s < E },  class K unbounded,
 *
 * so the first walk reads every Session up to `E + T` and the others the long Sessions of one class each
 * (`longSessionWindows`): the work is bounded by the range, the day after it, each class's completions within twice its
 * longest length after the end, and the Sessions of `2^K` days or more completed later, not by all history since the
 * range. The walks are disjoint. `key` and `after` are the keyset key and cursor each walk's bounds are written on.
 */
function overlapWalks(
  key: readonly [KeyColumnSql, ...KeyColumnSql[]],
  { start, end }: { start: string; end: string },
  after: readonly CursorValue[] | undefined,
) {
  const windows = longSessionWindows(end);
  return [
    {
      index: LIVE_BY_COMPLETION,
      where: "s.voided_at IS NULL",
      bounds: keyBoundsSql(key, { from: start, before: windows[0]?.from }, after),
    },
    ...windows.map(({ lengthClass, from, before }) => ({
      index: "idx_sessions_long_completed" as const,
      where: `${LENGTH_CLASS_SQL("s.")} = ${lengthClass} AND ${LONG_SESSION_SQL("s.")}`,
      bounds: keyBoundsSql(key, { from, before }, after),
    })),
  ];
}

/**
 * One project's Sessions of the range, in key order: each walk is in key order through its index, so SQLite merges them
 * without a sort and stops at the row limit.
 */
function sessionsRead(range: ClosedCalendarRange, after: readonly CursorValue[] | undefined) {
  const walks = overlapWalks(sourceKey("s"), range, after);
  const selects = walks.map(
    (walk) => `${SESSION_ROW_SQL}
              FROM ${throughIndex(walk.index, "s")}
              WHERE s.project_id = ? AND ${walk.where} AND ${STARTED_BEFORE_SQL("s")} ${walk.bounds.sql}`,
  );
  return {
    sql: `${selects.join("\n              UNION ALL ")}
              ORDER BY at DESC, walk_seq DESC LIMIT ?`,
    /** All but the row limit, for one project. */
    parameters: (projectId: string): SQLInputValue[] =>
      walks.flatMap((walk) => [projectId, range.end, range.end, ...walk.bounds.parameters]),
  };
}

/**
 * Each Knowledge source of one project, in key order through its own index: created and superseded Knowledge
 * `idx_knowledge_project_created_walk` and `idx_knowledge_project_superseding`, feedback
 * `idx_knowledge_feedback_project_occurred_walk`, each named with `throughIndex`, and the Knowledge a feedback or
 * replacement row names by its primary key: several indexes fit each walk, and the planner statistics chose among them
 * (docs/architecture.md, "資料庫沒有規劃器統計"). `bounds` is the source's range and the rows strictly after the cursor's
 * stream key as one bound per side (`keyBoundsSql`); a stream row's `sub` is 0, so the row the cursor names is never
 * read again. Parameters: project, the bounds' parameters, then the row limit.
 */
function sourceSql(source: KnowledgeSource, bounds: string): string {
  // The rank is a constant inside one source, so ordering by it would only cost a sort.
  const { at, walk } = SOURCE_KEY[source];
  const rank = SOURCE_RANK[source];
  const orderBySql = `ORDER BY ${at} DESC, ${walk} DESC`;
  switch (source) {
    case "c":
      return `SELECT 'c' AS source, ${rank} AS source_rank, k.created_at AS at, k.id AS key, k.walk_seq, k.project_id, k.title, k.id AS knowledge_id,
                'created' AS kind, k.session_id, NULL AS superseded_by
              FROM ${throughIndex("idx_knowledge_project_created_walk", "k")}
              WHERE k.project_id = ? ${bounds} ${orderBySql} LIMIT ?`;
    case "f":
      return `SELECT 'f' AS source, ${rank} AS source_rank, f.occurred_at AS at, f.id AS key, f.walk_seq, f.project_id, k.title, k.id AS knowledge_id,
                CASE WHEN f.kind = 'contradicted' THEN 'contradicted' ELSE 'confirmed' END AS kind, f.session_id,
                NULL AS superseded_by
              FROM ${throughIndex("idx_knowledge_feedback_project_occurred_walk", "f")}
                CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = f.knowledge_id
              WHERE f.project_id = ? AND ${LIVE_FEEDBACK_SQL("f")}
                ${bounds} ${orderBySql} LIMIT ?`;
    case "r":
      return `SELECT 'r' AS source, ${rank} AS source_rank, replacement.created_at AS at, replacement.id AS key,
                replacement.walk_seq, old.project_id, old.title,
                old.id AS knowledge_id, 'superseded' AS kind, NULL AS session_id, replacement.id AS superseded_by
              FROM ${throughIndex("idx_knowledge_project_superseding", "replacement")}
                CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "old")} ON old.id = replacement.supersedes_id
              WHERE replacement.project_id = ? AND replacement.supersedes_id IS NOT NULL
                ${bounds} ${orderBySql} LIMIT ?`;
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
    ...(row.verification === "partial"
      ? { verificationStatus: "passed", partiallyVerified: true }
      : { verificationStatus: row.verification! }),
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

/** The key of a stream row, with `sub` 0. */
function positionOf(row: StreamRow): Position {
  return { at: row.at, source_rank: row.source_rank, walk_seq: row.walk_seq, sub: 0 };
}

/** A Session's completion as a key column of the totals' bounds. */
const COMPLETED_AT: KeyColumnSql = { sql: "s.completed_at", direction: "asc", kind: "timestamp" };

/**
 * Counts over rows of one Session's `verification` each: worked out once per Session, in a subquery `LIMIT -1` keeps
 * whole, and filtered on, which steps less than adding up a comparison per count.
 */
const COUNTS_SQL = `COUNT(*) AS sessions, COUNT(*) FILTER (WHERE verification IN ('passed', 'partial')) AS passed,
  COUNT(*) FILTER (WHERE verification = 'failed') AS failed, COUNT(*) FILTER (WHERE verification = 'partial') AS partial,
  COUNT(*) FILTER (WHERE verification = 'in_progress') AS inProgress`;

/** The counts as answered: `inProgress` only where there is something in progress. */
function toCounts<T extends TimelineSessionCounts>(row: T): T {
  const { inProgress, ...counts } = row;
  return (inProgress ? { ...counts, inProgress } : counts) as T;
}

export class TimelineRepository {
  public constructor(private readonly db: DatabaseSync) {}

  /**
   * One page of the merged stream of Sessions, Knowledge events and link rows in the range, newest first, in one read
   * transaction. Every source of every project is walked through its own index and merged lazily. A live link between
   * two Sessions of the stream is a row directly after its older end, read from that Session's link ranges when the
   * merge emits it (`linkRows`). The links of all the page's Sessions come from one anchored read (four statements,
   * however many Sessions), pulled as the page consumes them. So a page reads its rows, one look-ahead row and one head
   * row per source and project, and at most `max(limit, LINK_CANDIDATE_METER)` link candidates,
   * one look-ahead candidate and one head per link range: it never reads the range or a degree.
   */
  public timeline(options: TimelineOptions): TimelineRows | KeysetRefusal {
    return runReadTransaction(this.db, () => this.page(options));
  }

  private page(options: TimelineOptions): TimelineRows | KeysetRefusal {
    const scope: KeysetScope = keysetScope(this.db);
    // The cursor belongs to the range's instants: a page after the first reads the zone only through them (the day
    // buckets of the totals are on the first page).
    const query: KeysetQuery = {
      filter: { projectId: options.scope },
      range: { from: options.range.start, before: options.range.end },
    };
    let from: readonly CursorValue[] | undefined;
    if (options.cursor !== undefined) {
      const values = readKeysetCursor(TIMELINE_STREAM, options.cursor, query, scope);
      if ("outcome" in values) return values;
      from = values;
    }
    const limit = clampLimit(TIMELINE_STREAM, options.limit);
    const rows: PageRow[] = [];
    // The link candidates this page may decide (the meter rule's first form).
    const meter: ReadMeter = { remaining: Math.max(limit, LINK_CANDIDATE_METER) };
    let last: Position | undefined;
    let cut: PartialReason | undefined;

    /** Reads the link rows of `anchor`, place `ordinal` of `candidates`; false when the page ends inside them. */
    const linksOf = (anchor: Anchor, ordinal: number, candidates: AnchoredLinks): boolean => {
      const read = this.linkRows(anchor, ordinal, candidates, options, limit - rows.length, meter);
      rows.push(...read.items.map((link): PageRow => ({ type: "link", link })));
      if (read.last !== undefined)
        last = { at: anchor.at, source_rank: SOURCE_RANK.s, walk_seq: anchor.walk_seq, sub: read.last };
      if (read.ended) return true;
      cut = rows.length >= limit ? "page_limit" : "work_budget";
      return false;
    };
    /** The links of the anchor list in scope: as many as the meter can still decide, and one more to tell the end. */
    const candidatesOf = (anchors: PageAnchors) => anchoredLinkCandidates(anchors, meter.remaining + 1);

    // A cursor at a Session (or inside its link rows) first finishes that Session's link rows, if it is still a
    // Session of the stream at the same place; otherwise its links are no rows of the stream any more.
    if (from !== undefined && from[1] === SOURCE_RANK.s) {
      const anchor = this.anchorAt(from[2] as number, from[0] as string, options);
      if (
        anchor &&
        !withPageAnchors(this.db, [[anchor.id, from[3] as number]], (anchors) =>
          linksOf(anchor, 0, candidatesOf(anchors)),
        )
      )
        return this.finish(rows, options, from, query, scope, last!, cut!);
    }

    const streamFrom = from?.slice(0, 3);
    const fetch = limit - rows.length + 1;
    const read = (sql: string, parameters: (projectId: string) => SQLInputValue[]) =>
      options.projectIds.map(
        (projectId) => this.db.prepare(sql).iterate(...parameters(projectId), fetch) as Iterator<StreamRow>,
      );
    const sessions = sessionsRead(options.range, streamFrom);
    const partitions = [
      ...read(sessions.sql, sessions.parameters),
      ...KNOWLEDGE_SOURCES.flatMap((source) => {
        const range = { from: options.range.start, before: options.range.end };
        const bounds = keyBoundsSql(sourceKey(source), range, streamFrom);
        return read(sourceSql(source, bounds.sql), (projectId) => [projectId, ...bounds.parameters]);
      }),
    ];
    const stream = mergeInKeyOrder(partitions, compareStream, fetch);
    // The Sessions the page can list: the last of `fetch` rows only tells that a row follows, so it is never listed.
    // Each Session pushed below is the next place of this list, so `ordinal` follows the same filter.
    const listable = stream.slice(0, fetch - 1).filter((row) => row.source === "s");
    withPageAnchors(
      this.db,
      listable.map((row) => [row.key, 0] as const),
      (anchors) => {
        const candidates = candidatesOf(anchors);
        let ordinal = 0;
        for (const row of stream) {
          if (rows.length >= limit) {
            cut = "page_limit";
            return;
          }
          rows.push({ type: "stream", row });
          last = positionOf(row);
          if (row.source !== "s") continue;
          if (!linksOf({ id: row.key, at: row.at, walk_seq: row.walk_seq }, ordinal, candidates)) return;
          ordinal += 1;
        }
      },
    );
    return this.finish(rows, options, from, query, scope, last, cut);
  }

  private finish(
    rows: readonly PageRow[],
    options: TimelineOptions,
    from: readonly CursorValue[] | undefined,
    query: KeysetQuery,
    scope: KeysetScope,
    last: Position | undefined,
    cut: PartialReason | undefined,
  ): TimelineRows {
    const stream = rows.flatMap((row) => (row.type === "stream" ? [row.row] : []));
    const completeness: Completeness =
      cut === undefined || last === undefined
        ? COMPLETE
        : { state: "partial", reason: cut, nextCursor: resumeCursor(TIMELINE_STREAM, last, from, query, scope) };
    return {
      sessions: stream.filter((row) => row.source === "s").map(toSession),
      knowledgeEvents: stream.filter((row) => row.source !== "s").map(toEvent),
      links: rows.flatMap((row) => (row.type === "link" ? [row.link] : [])),
      completeness,
      ...(options.cursor === undefined ? { totals: this.totals(options) } : {}),
    };
  }

  /** The Session at stream position `(at, walk_seq)` when it is still a Session of this stream. */
  private anchorAt(walkSeq: number, at: string, options: TimelineOptions): Anchor | undefined {
    const row = this.db
      .prepare(
        `SELECT s.id, s.completed_at AS at, s.walk_seq FROM sessions s
         WHERE s.walk_seq = ? AND s.voided_at IS NULL AND s.completed_at = ? AND s.completed_at >= ?
           AND ${STARTED_BEFORE_SQL("s")} AND s.project_id IN (SELECT value FROM json_each(?))`,
      )
      .get(
        walkSeq,
        at,
        options.range.start,
        options.range.end,
        options.range.end,
        JSON.stringify(options.projectIds),
      ) as Anchor | undefined;
    return row;
  }

  /**
   * The link rows of `anchor` after link `after`: its live links whose other Session is a Session of this stream (live,
   * in scope, in the range) that comes before it, so each link is a row once, under its older end. All four relation
   * ranges are read (`all`): a `continues` link usually points from the newer Session to the older, but nothing keeps
   * a link from the other way round. Every candidate decided costs one from the page's meter. `last` is the `walk_seq`
   * of the last candidate decided; `ended` when no candidate is left after it. With no room left on the page, one
   * look-ahead row tells whether any candidate is left. The candidates are this anchor's rows of the page's anchored
   * read, place `ordinal`: a row of a later place is the end of this anchor's.
   */
  private linkRows(
    anchor: Anchor,
    ordinal: number,
    candidates: AnchoredLinks,
    options: TimelineOptions,
    room: number,
    meter: ReadMeter,
  ): { items: TimelineLink[]; last?: number; ended: boolean } {
    const mine = (): AnchoredLinkCandidate | undefined => {
      const row = candidates.peek();
      return row !== undefined && row.anchor === ordinal ? row : undefined;
    };
    if (room <= 0) return { items: [], ended: mine() === undefined };
    // No `return`: `readBounded` closing this view must not close the page's read.
    const stream: Iterator<AnchoredLinkCandidate> = {
      next: () => {
        const row = mine();
        if (row === undefined) return { done: true, value: undefined };
        candidates.take();
        return { done: false, value: row };
      },
    };
    const projects = new Set(options.projectIds);
    const { start, end } = options.range;
    const accept = (candidate: AnchoredLinkCandidate): TimelineLink | undefined => {
      if (candidate.other_id === null || candidate.voided_at !== null || candidate.completed_at === null)
        return undefined;
      if (candidate.project_id === null || !projects.has(candidate.project_id)) return undefined;
      const { started_at, completed_at } = candidate;
      if (completed_at < start || effectiveStart({ started_at, completed_at }) >= end) return undefined;
      const newer =
        candidate.completed_at > anchor.at ||
        (candidate.completed_at === anchor.at && candidate.other_walk_seq! > anchor.walk_seq);
      if (!newer) return undefined;
      return candidate.direction === 0
        ? { sessionId: anchor.id, relatedSessionId: candidate.other_id, relation: candidate.relation }
        : { sessionId: candidate.other_id, relatedSessionId: anchor.id, relation: candidate.relation };
    };
    const read = readBounded(stream, { accept, limit: room, meter });
    if (read.state === "not_read") return { items: [], ended: false };
    return { items: read.items, ...(read.last ? { last: read.last.walk_seq } : {}), ended: read.state === "ended" };
  }

  /**
   * Counts over the whole range in SQL, never from listed rows. A Session counts on the day it completed in the reading
   * zone; one that started in the range and completed after it counts in `completedAfterRange`, so the day buckets are
   * the range's days only. Each day bucket is a range read between two day starts; the range rule caps the range at 366
   * days.
   */
  private totals(options: TimelineOptions): TimelineTotals {
    const { range } = options;
    const { start, end } = range;
    const projects = JSON.stringify(options.projectIds);
    // Both counts read a project's live Sessions by completion through the index the stream reads (named: without it,
    // statistics of two ages turned the count after the range into a scan of every Session), each scope project
    // driving its own seek: as `project_id IN (...)` on the index, the statistics decided whether SQLite sought each
    // project or stepped through the index past them (`OP_SeekScan`).
    // Which Sessions count: live ones of the scope. A day bucket bounds `completed_at` before the range's end, which
    // holds the start too (a Session starts no later than it completes); one completed from the end on counts when it
    // started before it.
    const sessionsOfScope = `CROSS JOIN ${SESSIONS_BY_COMPLETION} ON s.project_id = scope_project.value AND s.voided_at IS NULL`;
    const days = this.db
      .prepare(
        `SELECT date, ${COUNTS_SQL}
           FROM (SELECT day.key AS place, day.value ->> 0 AS date, ${SESSION_VERIFICATION_SQL("s")} AS verification
             FROM json_each(?) day CROSS JOIN json_each(?) scope_project ${sessionsOfScope} AND ${dayBucketSql("s.completed_at", "day")}
             LIMIT -1)
           GROUP BY place ORDER BY place`,
      )
      .all(dayBucketsJson(calendarRangeDays(range)), projects) as unknown as Array<
      TimelineSessionCounts & { date: string }
    >;
    // Completed from the end on and started before it: the stream's walks (`overlapWalks`) from the end on.
    const walks = overlapWalks([COMPLETED_AT], { start: end, end }, undefined);
    const completedAfterRange = this.db
      .prepare(
        `SELECT ${COUNTS_SQL}
           FROM (${walks
             .map(
               (walk) => `SELECT ${SESSION_VERIFICATION_SQL("s")} AS verification
             FROM json_each(?) scope_project CROSS JOIN ${throughIndex(walk.index, "s")} ON s.project_id = scope_project.value
             WHERE ${walk.where} AND ${STARTED_BEFORE_SQL("s")} ${walk.bounds.sql}`,
             )
             .join(" UNION ALL ")} LIMIT -1)`,
      )
      .get(
        ...walks.flatMap((walk) => [projects, end, end, ...walk.bounds.parameters]),
      ) as unknown as TimelineSessionCounts;
    const count = (sql: string) => (this.db.prepare(sql).get(projects, start, end) as { total: number }).total;
    const feedback = this.db
      .prepare(
        `SELECT SUM(f.kind = 'contradicted') AS contradicted, SUM(f.kind <> 'contradicted') AS confirmed
         FROM json_each(?) j
         CROSS JOIN ${throughIndex("idx_knowledge_feedback_project_occurred_walk", "f")}
           ON f.project_id = j.value AND f.occurred_at >= ? AND f.occurred_at < ?
         WHERE ${LIVE_FEEDBACK_SQL("f")} AND EXISTS (${KNOWLEDGE_EXISTS_SQL("f.knowledge_id")})`,
      )
      .get(projects, start, end) as { contradicted: number | null; confirmed: number | null };
    return {
      days: days.map(toCounts),
      completedAfterRange: toCounts(completedAfterRange),
      knowledgeEvents: {
        created: count(
          `SELECT COUNT(*) AS total FROM json_each(?) j
           CROSS JOIN ${throughIndex("idx_knowledge_project_created_walk", "k")}
             ON k.project_id = j.value AND k.created_at >= ? AND k.created_at < ?`,
        ),
        confirmed: feedback.confirmed ?? 0,
        contradicted: feedback.contradicted ?? 0,
        superseded: count(
          `SELECT COUNT(*) AS total FROM json_each(?) j
           CROSS JOIN ${throughIndex("idx_knowledge_project_superseding", "replacement")}
             ON replacement.project_id = j.value AND replacement.supersedes_id IS NOT NULL
               AND replacement.created_at >= ? AND replacement.created_at < ?
           WHERE EXISTS (${KNOWLEDGE_EXISTS_SQL("replacement.supersedes_id")})`,
        ),
      },
    };
  }
}
