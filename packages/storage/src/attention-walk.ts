/**
 * Prototype of the attention list as a keyset walk over one ordered stream per (kind, reason).
 *
 *   list(now) = { i | source(i) holds, project tracked, not putAway(i, now) }
 *   key(i)    = (priority of the reason, at desc, kind, seq desc, sub)
 *
 * A reason has one priority, so streams of two priorities never interleave: the walk opens the tiers in order and merges
 * inside one (binary heap, `mergedInKeyOrder`). Inside a stream the projects are merged by the queue of a recursive CTE,
 * one index seek per row: O(P + rows) seeks in one statement, whatever the number of rows stored.
 */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ATTENTION_KINDS, type AttentionKind, type AttentionReason } from "@work-intelligence/core";
import { isSeen, type ReminderFacts } from "./attention-facts.js";
import { mergedInKeyOrder } from "./query/keyset.js";
import { answersReportRequestSql } from "./report-versions.js";
import { runReadTransaction } from "./sqlite-transaction.js";

/** The rows one request may examine; a page cut by it goes on from the last row examined. */
export const SCAN_LIMIT = 5_000;
/** The visible rows a first page counts; above it the total is "at least". */
export const TOTAL_LIMIT = 100;

/** [priority, at, kind, seq, sub] */
export type WalkKey = readonly [number, string, number, number, number];
/** A place in the walk and the instant its snoozes are compared with, fixed by the first page. */
export interface WalkCursor {
  readonly key: WalkKey;
  readonly asOf: string;
}
export interface PutAwayCursor {
  readonly key: readonly [string, number];
  readonly asOf: string;
}
export interface WalkQuery {
  projectId?: string;
  kind?: AttentionKind;
  limit?: number;
  now?: string;
}
export interface WalkRow {
  key: WalkKey;
  kind: AttentionKind;
  reason: AttentionReason;
  sourceId: string;
  projectId: string | null;
  sessionId: string | null;
}
type Stored = { state: "visible" | "hidden" | "snoozed"; snoozed_until: string | null; source_revision: string };
type StreamRow = {
  at: string;
  seq: number;
  sub: number;
  source_id: string;
  project_id: string | null;
  session_id: string | null;
} & { [Column in keyof Stored]: Stored[Column] | null };
type Candidate = WalkRow & { stored?: Stored };
export interface KindCoverage {
  kind: AttentionKind;
  /** `partial`: not read to its end by this request. */
  state: "complete" | "partial" | "failed";
}
export interface WalkPage {
  items: WalkRow[];
  nextCursor?: WalkCursor;
  /** First page only. */
  total?: { value: number; exact: boolean };
  groups: KindCoverage[];
  examined: number;
}

/** What the reminders of a kind are compared by: read for those among `ids` that a choice stands on. */
export type FactsOf = (rows: readonly WalkRow[]) => ReadonlyMap<string, ReminderFacts>;
export interface WalkDependencies {
  /** Before the first page only: a request that was left processing becomes failed, which moves it to another tier. */
  refreshRequests?(): void;
  knowledgeFacts: FactsOf;
  pageFacts: FactsOf;
}

interface Stream {
  kind: AttentionKind;
  reason: AttentionReason;
  priority: number;
  /** `queue`: rows of each project through an index; `heads`: the newest row of each project stands for the project. */
  shape: "queue" | "heads";
  table: string;
  index: string;
  at: string;
  seq: string;
  /** The index range of a project's rows, of the row alias given. */
  where: (row: string) => string;
  /** Rows that belong to no project are read too. */
  unscoped?: true;
  /** From the row `t` to the rows listed, and the conditions no index holds. */
  join?: string;
  holds?: string;
  source: string;
  sub?: string;
  session?: string;
}

const MAX = Number.MAX_SAFE_INTEGER;
const SEEN_HEAD = 2 + 64 + 1;
const AFTER_ALL = "~";

const requestStream = (
  kind: "synthesis" | "backfill",
  reason: "failed" | "pending" | "processing",
  priority: number,
): Stream => {
  const table = kind === "synthesis" ? "report_synthesis_requests" : "metadata_backfill_requests";
  const later =
    kind === "synthesis"
      ? `report_synthesis_requests b INDEXED BY idx_report_synthesis_requests_scope
          WHERE ${answersReportRequestSql("b", "t")}`
      : `metadata_backfill_requests b INDEXED BY idx_metadata_backfill_requests_scope
          WHERE b.project_id IS t.project_id AND b.status IN ('pending','processing','completed','failed','cancelled')
            AND b.scope_type = t.scope_type AND b.requested_at >= t.requested_at
            AND (b.requested_at > t.requested_at OR b.id > t.id)`;
  return {
    kind,
    reason,
    priority,
    shape: "queue",
    table,
    index: kind === "synthesis" ? "idx_report_synthesis_requests_list" : "idx_metadata_backfill_requests_scope",
    at: "requested_at",
    seq: "walk_seq",
    where: (row) => `${row}.status = '${reason}'`,
    unscoped: true,
    holds: `NOT EXISTS (SELECT 1 FROM ${later})
      AND NOT EXISTS (SELECT 1 FROM json_each(t.source_session_ids_json) j
        WHERE (SELECT s.voided_at IS NULL AND (t.project_id IS NULL OR s.project_id = t.project_id)
            AND (SELECT p.status FROM projects p WHERE p.id = s.project_id) = 'tracked'
          FROM sessions s INDEXED BY sqlite_autoindex_sessions_1 WHERE s.id = j.value) IS NOT 1)`,
    source: "t.id",
  };
};
/** A rule or a page: one row per waiting record, with the one reason it is listed for. */
const waitingStream = (
  kind: "knowledge" | "knowledge_page",
  reason: "review" | "stale" | "requested" | "new_data",
  priority: number,
): Stream => ({
  kind,
  reason,
  priority,
  shape: "queue",
  table: kind === "knowledge" ? "knowledge_waiting" : "page_waiting",
  index: kind === "knowledge" ? "idx_knowledge_waiting" : "idx_page_waiting",
  at: "at",
  seq: "walk_seq",
  where: (row) => `${row}.reason = '${reason}'`,
  source: kind === "knowledge" ? "t.knowledge_id" : "t.page_id",
});

export const STREAMS: readonly Stream[] = [
  requestStream("synthesis", "failed", 0),
  requestStream("backfill", "failed", 0),
  waitingStream("knowledge", "review", 0),
  waitingStream("knowledge_page", "review", 0),
  requestStream("synthesis", "pending", 1),
  requestStream("backfill", "pending", 1),
  {
    kind: "decision",
    reason: "pending",
    priority: 1,
    shape: "queue",
    table: "open_sessions",
    index: "idx_open_sessions_order",
    at: "completed_at",
    seq: "walk_seq",
    where: (row) => `${row}.kind = 'decision'`,
    join: `CROSS JOIN session_decisions d INDEXED BY idx_session_decisions_session_position ON d.session_id = t.session_id`,
    holds: "d.origin = 'agent_autonomous' AND d.review_status = 'pending' AND d.retired_at IS NULL",
    source: "d.id",
    sub: "d.position",
    session: "t.session_id",
  },
  waitingStream("knowledge", "stale", 2),
  waitingStream("knowledge_page", "requested", 3),
  waitingStream("knowledge_page", "new_data", 4),
  {
    kind: "metadata",
    reason: "missing",
    priority: 4,
    shape: "heads",
    table: "sessions",
    index: "idx_sessions_missing_details",
    at: "completed_at",
    seq: "walk_seq",
    where: (row) =>
      `${row}.voided_at IS NULL AND (${row}.changed_files_confirmed = 0 OR ${row}.verification_json IS NULL)`,
    source: "t.project_id",
  },
  {
    kind: "outstanding",
    reason: "open",
    priority: 5,
    shape: "heads",
    table: "open_sessions",
    index: "idx_open_sessions_order",
    at: "completed_at",
    seq: "walk_seq",
    where: (row) => `${row}.kind = 'outstanding'`,
    source: "t.project_id",
  },
  requestStream("synthesis", "processing", 6),
  requestStream("backfill", "processing", 6),
];

/**
 * One stream in key order. Bound: with a project its id, then (at, seq) of the place to go on after. `heads` reads the
 * head of every project and sorts them, since a project's place is its newest record's; its bound is on the head.
 */
export function streamSql(stream: Stream, project: boolean): string {
  const { table, index, seq, where } = stream;
  const at = `n.${stream.at}`;
  const tracked = `SELECT p.id FROM projects p INDEXED BY idx_projects_status_id WHERE p.status = 'tracked'`;
  const partitions = project
    ? `${tracked} AND p.id = ?3`
    : `${tracked}${stream.unscoped ? " UNION ALL SELECT NULL" : ""}`;
  const same = stream.unscoped ? "IS" : "=";
  const next = (partition: string, bound: string) => `(SELECT n.rowid FROM ${table} n INDEXED BY ${index}
      WHERE n.project_id ${same} ${partition} AND ${where("n")} ${bound}
      ORDER BY ${at} DESC, n.${seq} DESC LIMIT 1)`;
  // `+` takes the queue columns' affinity away: with it, SQLite seeks on the time alone and passes over every row of
  // that instant again at each step.
  const before = (atBound: string, seqBound: string) => `AND (${at}, n.${seq}) < (+${atBound}, +${seqBound})`;
  const atOfT = `t.${stream.at}`;
  const listed = `${stream.source} AS source_id, t.project_id, ${stream.session ?? "NULL"} AS session_id,
      ${stream.sub ?? "0"} AS sub`;
  const walked =
    stream.shape === "queue"
      ? `WITH RECURSIVE parts(p) AS MATERIALIZED (${partitions}),
    queue(p, at, seq, id) AS (
      SELECT parts.p, ${atOfT}, t.${seq}, t.rowid
        FROM parts CROSS JOIN ${table} t ON t.rowid = ${next("parts.p", before("?1", "?2"))}
      UNION ALL
      SELECT queue.p, ${atOfT}, t.${seq}, t.rowid
        FROM queue CROSS JOIN ${table} t ON t.rowid = ${next("queue.p", before("queue.at", "queue.seq"))}
      ORDER BY 2 DESC, 3 DESC)`
      : `WITH parts(p) AS MATERIALIZED (${partitions}),
    queue(p, at, seq, id) AS (
      SELECT parts.p, ${atOfT}, t.${seq}, t.rowid
        FROM parts CROSS JOIN ${table} t ON t.rowid = ${next("parts.p", "")}
      WHERE (${atOfT}, t.${seq}) < (?1, ?2) ORDER BY 2 DESC, 3 DESC LIMIT -1)`;
  return `${walked}
    SELECT queue.at, queue.seq, ${listed}, a.state, a.snoozed_until, a.source_revision
    FROM queue CROSS JOIN ${table} t ON t.rowid = queue.id ${stream.join ?? ""}
    LEFT JOIN attention_preferences a INDEXED BY sqlite_autoindex_attention_preferences_2
      ON a.project_id = t.project_id AND a.kind = '${stream.kind}' AND a.source_id = ${stream.source}
    ${stream.holds ? `WHERE ${stream.holds}` : ""}`;
}

const kindRank = (kind: AttentionKind) => ATTENTION_KINDS.indexOf(kind);

export function compareWalkKeys(a: WalkKey, b: WalkKey): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] > b[1] ? -1 : 1;
  if (a[2] !== b[2]) return a[2] - b[2];
  if (a[3] !== b[3]) return b[3] - a[3];
  return a[4] - b[4];
}

/** Where a stream goes on after `key`, on its own (at, seq); a Session cut between two of its decisions is read again. */
function boundOf(stream: Stream, key: WalkKey | undefined): [string, number] {
  if (!key || stream.priority !== key[0]) return [AFTER_ALL, MAX];
  const rank = kindRank(stream.kind);
  if (rank < key[2]) return [key[1], -1];
  if (rank > key[2]) return [key[1], MAX];
  return [key[1], stream.sub ? key[3] + 1 : key[3]];
}

const itemId = (row: Pick<WalkRow, "kind" | "projectId" | "sourceId">) =>
  JSON.stringify([row.kind, row.projectId, row.sourceId]);

export class AttentionWalk {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: WalkDependencies,
    private readonly limits = { scan: SCAN_LIMIT, total: TOTAL_LIMIT },
  ) {}

  public page(query: WalkQuery, cursor?: WalkCursor): WalkPage {
    const asOf = cursor?.asOf ?? query.now ?? new Date().toISOString();
    if (!cursor) this.dependencies.refreshRequests?.();
    return runReadTransaction(this.db, () => this.readPage(query, cursor?.key, asOf));
  }

  private readPage(query: WalkQuery, after: WalkKey | undefined, asOf: string): WalkPage {
    const limit = query.limit ?? 20;
    const states = new Map<AttentionKind, KindCoverage["state"]>(
      (query.kind ? [query.kind] : ATTENTION_KINDS).map((kind) => [kind, "partial"]),
    );
    const source = this.candidates(query, after, states);
    const wanted = after ? limit + 1 : Math.max(limit + 1, this.limits.total + 1);
    const visible: WalkRow[] = [];
    let examined = 0;
    let last: WalkKey | undefined;
    let ended = false;
    try {
      while (!ended && visible.length < wanted && examined < this.limits.scan) {
        const chunk: Candidate[] = [];
        const room = Math.min(wanted - visible.length, this.limits.scan - examined);
        while (chunk.length < room) {
          const next = source.next();
          if (next.done) {
            ended = true;
            break;
          }
          chunk.push(next.value);
        }
        examined += chunk.length;
        last = chunk.at(-1)?.key ?? last;
        visible.push(...this.withoutPutAway(chunk, asOf, states));
      }
    } finally {
      source.return?.();
    }
    if (ended) for (const [kind, state] of states) if (state === "partial") states.set(kind, "complete");
    const items = visible.slice(0, limit).map(({ key, kind, reason, sourceId, projectId, sessionId }) => ({
      key,
      kind,
      reason,
      sourceId,
      projectId,
      sessionId,
    }));
    // A full page goes on after its last item. One the scan limit cut goes on after the last row examined.
    const key =
      visible.length > limit || (items.length === limit && !ended) ? items.at(-1)!.key : ended ? undefined : last;
    return {
      items,
      ...(key ? { nextCursor: { key, asOf } } : {}),
      ...(after
        ? {}
        : {
            total: {
              value: Math.min(visible.length, this.limits.total),
              exact: ended && visible.length <= this.limits.total,
            },
          }),
      groups: [...states].map(([kind, state]) => ({ kind, state })),
      examined,
    };
  }

  /** The rows of every stream in key order, tier by tier. A stream that fails ends, and its kind is reported. */
  private *candidates(
    query: WalkQuery,
    after: WalkKey | undefined,
    states: Map<AttentionKind, KindCoverage["state"]>,
  ): Generator<Candidate, void, undefined> {
    const streams = STREAMS.filter(({ kind }) => !query.kind || kind === query.kind);
    for (const priority of [...new Set(streams.map((stream) => stream.priority))].sort((a, b) => a - b)) {
      if (after && priority < after[0]) continue;
      const tier = streams.filter((stream) => stream.priority === priority && states.get(stream.kind) !== "failed");
      yield* mergedInKeyOrder(
        tier.map((stream) => this.read(stream, query.projectId, after, states)),
        (a, b) => compareWalkKeys(a.key, b.key),
      );
    }
  }

  private *read(
    stream: Stream,
    projectId: string | undefined,
    after: WalkKey | undefined,
    states: Map<AttentionKind, KindCoverage["state"]>,
  ): Generator<Candidate, void, undefined> {
    const resume = after && after[0] === stream.priority ? after : undefined;
    let previous = resume;
    try {
      const parameters: SQLInputValue[] = [...boundOf(stream, resume), ...(projectId ? [projectId] : [])];
      const rows = this.db.prepare(streamSql(stream, projectId !== undefined)).iterate(...parameters);
      for (const row of rows as Iterable<unknown> as Iterable<StreamRow>) {
        const key: WalkKey = [stream.priority, row.at, kindRank(stream.kind), row.seq, row.sub];
        // Only the Session the last page ended in is read again.
        if (resume && compareWalkKeys(key, resume) <= 0) continue;
        if (previous && compareWalkKeys(key, previous) <= 0) throw new Error(`${stream.kind} is not in key order.`);
        previous = key;
        yield candidate(stream, key, row);
      }
    } catch {
      states.set(stream.kind, "failed");
    }
  }

  private withoutPutAway(
    rows: readonly Candidate[],
    asOf: string,
    states: Map<AttentionKind, KindCoverage["state"]>,
  ): Candidate[] {
    const chosen = rows.filter(({ stored }) => stored && stands(stored, asOf));
    const facts = this.factsOf(chosen, states);
    return rows.filter((row) => {
      if (states.get(row.kind) === "failed") return false;
      const found = facts.get(itemId(row));
      return !(row.stored && stands(row.stored, asOf) && found && isSeen(row.stored.source_revision, found));
    });
  }

  private factsOf(
    rows: readonly Candidate[],
    states: Map<AttentionKind, KindCoverage["state"]>,
  ): Map<string, ReminderFacts> {
    const facts = new Map<string, ReminderFacts>();
    for (const kind of new Set(rows.map((row) => row.kind))) {
      const wanted = rows.filter((row) => row.kind === kind);
      try {
        for (const row of wanted) {
          if (kind === "decision") facts.set(itemId(row), { own: [], related: [] });
          else if (kind === "synthesis" || kind === "backfill")
            facts.set(itemId(row), { own: [row.reason], related: [] });
          else if (kind === "outstanding" || kind === "metadata")
            facts.set(itemId(row), { own: [], related: this.countedRecords(kind, row) });
        }
        if (kind === "knowledge" || kind === "knowledge_page") {
          const read = kind === "knowledge" ? this.dependencies.knowledgeFacts : this.dependencies.pageFacts;
          const found = read(wanted);
          for (const row of wanted) if (found.has(row.sourceId)) facts.set(itemId(row), found.get(row.sourceId)!);
        }
      } catch {
        states.set(kind, "failed");
      }
    }
    return facts;
  }

  /**
   * The records a counted reminder is over. More of them than the choice holds means one is new (pigeonhole), so one
   * more than it holds is all that is read: the cost is bounded by the user's own stored choice.
   */
  private countedRecords(kind: "outstanding" | "metadata", row: Candidate): string[] {
    const held = Math.max(0, (row.stored!.source_revision.length - SEEN_HEAD) / 16);
    const sql =
      kind === "metadata"
        ? `SELECT s.id AS record FROM sessions s INDEXED BY idx_sessions_missing_details
           WHERE s.project_id = ? AND s.voided_at IS NULL
             AND (s.changed_files_confirmed = 0 OR s.verification_json IS NULL) LIMIT ?`
        : `SELECT i.id || '@' || COALESCE((SELECT MAX(e.created_at) FROM outstanding_item_events e
             INDEXED BY idx_outstanding_item_events_item
             WHERE e.item_id = i.id AND e.to_status = 'pending' AND e.from_status IS NOT NULL), '') AS record
           FROM open_sessions o INDEXED BY idx_open_sessions_order
           CROSS JOIN outstanding_items i INDEXED BY idx_outstanding_items_session ON i.source_session_id = o.session_id
           WHERE o.kind = 'outstanding' AND o.project_id = ? AND i.status = 'pending' LIMIT ?`;
    const records = this.db.prepare(sql).all(row.projectId, held + 1) as Array<{ record: string }>;
    return records.map(({ record }) => record);
  }

  /** The put-away reminders, newest choice first, read from the choices: the reminders nobody put away cost nothing. */
  public putAway(
    query: WalkQuery,
    cursor?: PutAwayCursor,
  ): {
    items: WalkRow[];
    nextCursor?: PutAwayCursor;
    examined: number;
  } {
    const asOf = cursor?.asOf ?? query.now ?? new Date().toISOString();
    return runReadTransaction(this.db, () => {
      const limit = query.limit ?? 20;
      const items: WalkRow[] = [];
      let examined = 0;
      let last: PutAwayCursor["key"] | undefined;
      const rows = this.db
        .prepare(putAwaySql(query))
        .iterate(
          ...([
            cursor?.key[0] ?? AFTER_ALL,
            cursor?.key[1] ?? MAX,
            query.projectId ?? null,
            query.kind ?? null,
          ] as SQLInputValue[]),
        );
      for (const row of rows as Iterable<unknown> as Iterable<
        { at: string; seq: number; kind: AttentionKind; project_id: string; source_id: string } & Stored
      >) {
        if (items.length === limit || examined === this.limits.scan)
          return { items, nextCursor: { key: last!, asOf }, examined };
        examined += 1;
        last = [row.at, row.seq];
        if (!stands(row, asOf)) continue;
        const current = this.current(row.kind, row.project_id, row.source_id);
        if (!current) continue;
        const states = new Map<AttentionKind, KindCoverage["state"]>();
        const found = this.factsOf([{ ...current, stored: row }], states).get(itemId(current));
        if (found && isSeen(row.source_revision, found)) items.push(current);
      }
      return { items, examined };
    });
  }

  /** The reminder of one source as it is now, by key. */
  public current(kind: AttentionKind, projectId: string, sourceId: string): WalkRow | undefined {
    for (const stream of STREAMS) {
      if (stream.kind !== kind) continue;
      const row = this.db.prepare(currentSql(stream)).get(projectId, sourceId) as unknown as StreamRow | undefined;
      if (!row) continue;
      const { stored: _stored, ...rest } = candidate(
        stream,
        [stream.priority, row.at, kindRank(kind), row.seq, row.sub],
        row,
      );
      return rest;
    }
    return undefined;
  }
}

function candidate(stream: Stream, key: WalkKey, row: StreamRow): Candidate {
  return {
    key,
    kind: stream.kind,
    reason: stream.reason,
    sourceId: row.source_id,
    projectId: row.project_id,
    sessionId: row.session_id,
    ...(row.state ? { stored: row as Stored } : {}),
  };
}

function stands(stored: Pick<Stored, "state" | "snoozed_until">, asOf: string): boolean {
  return stored.state === "hidden" || (stored.state === "snoozed" && (stored.snoozed_until ?? "") > asOf);
}

/** One source by its key, under the same conditions as its stream. */
export function currentSql(stream: Stream): string {
  const keyed: Partial<Record<AttentionKind, string>> = {
    decision: `session_decisions d INDEXED BY sqlite_autoindex_session_decisions_1
      CROSS JOIN open_sessions t INDEXED BY sqlite_autoindex_open_sessions_1
        ON t.kind = 'decision' AND t.session_id = d.session_id
      WHERE d.id = ?2 AND t.project_id = ?1`,
    knowledge: "knowledge_waiting t WHERE t.knowledge_id = ?2 AND t.project_id = ?1",
    knowledge_page: "page_waiting t WHERE t.page_id = ?2 AND t.project_id = ?1",
  };
  const at = `t.${stream.at}`;
  const from =
    stream.shape === "heads"
      ? `${stream.table} t INDEXED BY ${stream.index} WHERE t.project_id = ?1 AND ?1 = ?2`
      : (keyed[stream.kind] ?? `${stream.table} t WHERE t.id = ?2 AND t.project_id = ?1`);
  return `SELECT ${at} AS at, t.${stream.seq} AS seq, ${stream.source} AS source_id, t.project_id,
      ${stream.session ?? "NULL"} AS session_id, ${stream.sub ?? "0"} AS sub, NULL AS state
    FROM ${from} AND ${stream.where("t")}
      ${stream.holds ? `AND ${stream.holds}` : ""} ORDER BY 1 DESC, 2 DESC LIMIT 1`;
}

/** Newest choice first over the tracked projects, by the same queue as a stream. */
export function putAwaySql(query: WalkQuery): string {
  const next = (project: string, at: string, seq: string) => `(SELECT n.rowid FROM attention_preferences n
      INDEXED BY idx_attention_preferences_put_away
    WHERE n.project_id = ${project} AND n.state <> 'visible' AND (n.updated_at, n.walk_seq) < (+${at}, +${seq})
    ORDER BY n.updated_at DESC, n.walk_seq DESC LIMIT 1)`;
  return `WITH RECURSIVE parts(p) AS MATERIALIZED (SELECT p.id FROM projects p INDEXED BY idx_projects_status_id
      WHERE p.status = 'tracked' ${query.projectId ? "AND p.id = ?3" : ""}),
    queue(p, at, seq, id) AS (
      SELECT parts.p, a.updated_at, a.walk_seq, a.rowid FROM parts CROSS JOIN attention_preferences a
        ON a.rowid = ${next("parts.p", "?1", "?2")}
      UNION ALL
      SELECT queue.p, a.updated_at, a.walk_seq, a.rowid FROM queue CROSS JOIN attention_preferences a
        ON a.rowid = ${next("queue.p", "queue.at", "queue.seq")}
      ORDER BY 2 DESC, 3 DESC)
    SELECT queue.at, queue.seq, a.project_id, a.kind, a.source_id, a.state, a.snoozed_until, a.source_revision
    FROM queue CROSS JOIN attention_preferences a ON a.rowid = queue.id
    WHERE (?3 IS NULL OR a.project_id = ?3) AND (?4 IS NULL OR a.kind = ?4)`;
}
