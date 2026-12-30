import type { DatabaseSync } from "node:sqlite";
import type { SessionLinkRelation } from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { prepared, rebound, rowsOf } from "../prepared-statements.js";
import { mergedInKeyOrder } from "./keyset.js";
import { PAGE_ANCHORS, type PageAnchors } from "./page-anchors.js";
import { LIVE_LINK_SQL, SESSION_VERIFICATION_SQL } from "./validity.js";
import { byIdList, idListJson, LIVE_SESSION_SQL, TRACKED_PROJECT_SQL } from "./single-candidate.js";

/**
 * One live link of a Session as the index hands it over, with the other Session and its project as they are now.
 * Nothing about the other end is decided in SQL: a reader decides in `accept`.
 */
export interface LinkCandidate {
  walk_seq: number;
  relation: SessionLinkRelation;
  /** 0: this Session made the link (it is `session_id`); 1: the link was made to it (it is `related_session_id`). */
  direction: 0 | 1;
  other_id: string | null;
  /** The other Session's own `walk_seq`: with `completed_at`, its place in the timeline stream. */
  other_walk_seq: number | null;
  title: string | null;
  started_at: string | null;
  completed_at: string | null;
  voided_at: string | null;
  project_id: string | null;
  project_name: string | null;
  project_status: string | null;
}

/** One live link of an anchor Session of a timeline page, with what the timeline decides on. */
export interface AnchoredLinkCandidate {
  /** The place of the anchor Session in the list the read was given. */
  anchor: number;
  walk_seq: number;
  relation: SessionLinkRelation;
  direction: 0 | 1;
  other_id: string | null;
  other_walk_seq: number | null;
  started_at: string | null;
  completed_at: string | null;
  voided_at: string | null;
  project_id: string | null;
}

/** The anchored links still to be read: the next one without taking it, and taking it. Their scope closes them. */
export interface AnchoredLinks {
  peek(): AnchoredLinkCandidate | undefined;
  take(): void;
}

/** The raw rows a request may still read. Created by the request and passed to every read it opens. */
export interface ReadMeter {
  remaining: number;
}

/**
 * What a bounded read did: the stream ended; or rows remain after `last`, the last row decided; or nothing was read
 * because the meter was already spent. "more" always names a decided row, so a reader that resumes after `last` has moved.
 */
export type BoundedRead<Row, Item> =
  | { readonly state: "ended"; readonly items: Item[]; readonly last: Row | undefined }
  | { readonly state: "more"; readonly items: Item[]; readonly last: Row }
  | { readonly state: "not_read"; readonly items: Item[] };

/** One range of a live-link index: the links a Session made (direction 0) or received (1), of one relation. */
type LinkRange = readonly [direction: 0 | 1, relation: SessionLinkRelation];

const SIDES = [
  { side: "session_id", other: "related_session_id", index: "idx_session_links_from_walk" },
  { side: "related_session_id", other: "session_id", index: "idx_session_links_to_walk" },
] as const;

/**
 * One link range with its other Session and that Session's project. The project's name and status are scalar
 * subqueries on its primary key: a single-table key equality, which has one plan. As a LEFT JOIN the projects are a
 * loop whose index the planner chooses. The other Session is read through its primary key by name: `sessions` has two
 * unique indexes led by the id. The range names its live-link index: the links have several indexes led by either
 * Session, so the name leaves one (docs/architecture.md, "資料庫沒有規劃器統計").
 */
function range([index, relation]: LinkRange): string {
  const { side, other, index: name } = SIDES[index];
  return `SELECT l.walk_seq, l.relation, ${index} AS direction, s.id AS other_id, s.walk_seq AS other_walk_seq, s.title,
       s.started_at, s.completed_at, s.voided_at,
       s.project_id,
       (SELECT p.name FROM projects p WHERE p.id = s.project_id) AS project_name,
       (SELECT p.status FROM projects p WHERE p.id = s.project_id) AS project_status
  FROM ${throughIndex(name, "l")}
  LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = l.${other}
 WHERE l.${side} = ${rebound()} AND l.relation = '${relation}' AND ${LIVE_LINK_SQL("l")} AND l.walk_seq > ?`;
}

/**
 * One range for the page's anchor list, in (list place, `walk_seq`) order, declared in full: the outer loop is the
 * list's table (one row per place, its primary key), so SQLite joins each anchor's index range in `walk_seq` order
 * without a temporary B-tree, and the order holds whatever plan it picks. The range's index is named (`throughIndex`)
 * so the plan has one candidate index for it. The other end is read through
 * `idx_sessions_id_project` (`throughIndex`): `sessions` has two unique indexes led by `id`, and the name leaves one.
 * Parameter: the row limit.
 */
function anchoredRange([index, relation]: LinkRange): string {
  const { side, other, index: name } = SIDES[index];
  return `SELECT a.pos AS anchor, l.walk_seq, l.relation, ${index} AS direction, s.id AS other_id,
       s.walk_seq AS other_walk_seq, s.started_at, s.completed_at, s.voided_at, s.project_id
  FROM ${PAGE_ANCHORS} a
  CROSS JOIN ${throughIndex(name, "l")}
  LEFT JOIN ${throughIndex("idx_sessions_id_project", "s")} ON s.id = l.${other}
 WHERE l.${side} = a.id AND l.relation = '${relation}' AND ${LIVE_LINK_SQL("l")} AND l.walk_seq > a.after
 ORDER BY a.pos, l.walk_seq LIMIT ?`;
}

function rangesSql(ranges: readonly LinkRange[]): string {
  // By position: the joined Session also has a `walk_seq`, so the name would be ambiguous.
  return `${ranges.map(range).join("\nUNION ALL\n")}\nORDER BY 1`;
}

/** The ranges of each link read: every link of a Session; the Sessions it continues; its related Sessions, either way. */
const LINK_RANGES = {
  all: [
    [0, "continues"],
    [0, "related"],
    [1, "continues"],
    [1, "related"],
  ],
  parents: [[0, "continues"]],
  related: [
    [0, "related"],
    [1, "related"],
  ],
} as const satisfies Record<string, readonly LinkRange[]>;

export type LinkRead = keyof typeof LINK_RANGES;

/** How many index ranges each link read merges: a reader that may pass over a known row once per range counts them. */
export const LINK_READ_RANGES: Readonly<Record<LinkRead, number>> = {
  all: LINK_RANGES.all.length,
  parents: LINK_RANGES.parents.length,
  related: LINK_RANGES.related.length,
};

/**
 * Each link read as one statement over ranges of the live-link indexes on (side, relation, walk_seq). Every branch's
 * WHERE holds only key terms, so every index entry visited is one row returned: a statement's work is the rows it
 * returns. SQLite merges the ordered ranges itself (no temporary B-tree). Parameters: endpoint and after, once per
 * range. @internal test-only: exported for the plan and row-conservation tests and the VM-step bench.
 */
export const LINK_READS: Readonly<Record<LinkRead, string>> = {
  all: rangesSql(LINK_RANGES.all),
  parents: rangesSql(LINK_RANGES.parents),
  related: rangesSql(LINK_RANGES.related),
};

/**
 * The ranges of the `all` read for a page's anchor list, one statement each: the production reads of
 * `anchoredLinkCandidates`. @internal test-only export: only the plan test imports it, to plan these exact texts.
 */
export const ANCHORED_LINK_READS: readonly string[] = LINK_RANGES.all.map(anchoredRange);

/**
 * The parameters of `LINK_READS[read]`: endpoint and after for each of its ranges. @internal test-only: exported for
 * the plan and row-conservation tests and the VM-step bench.
 */
export function linkReadParameters(read: LinkRead, endpoint: string, after: number): Array<string | number> {
  return LINK_RANGES[read].flatMap(() => [endpoint, after]);
}

/**
 * The live links of `endpoint` in the read `read` after position `after`, pulled one row at a time. The start of the
 * walk is 0: `walk_seq` is at least 1 (the counter starts at 0 and an insert adds one before it stamps; a test holds it
 * after every migration and restore).
 */
export function linkCandidates(
  db: DatabaseSync,
  read: LinkRead,
  endpoint: string,
  after: number,
): Iterator<LinkCandidate> {
  return rowsOf<LinkCandidate>(db, LINK_READS[read], linkReadParameters(read, endpoint, after));
}

/** The Sessions that continue one: the incoming `continues` range. @internal test-only export: the plan test plans it. */
export const CONTINUATIONS_READ = rangesSql([[1, "continues"]]);

/**
 * Every live `continues` link `endpoint` made (`parents`) or received (`children`), in `walk_seq` order, for a walk that
 * reads many Sessions: each statement is prepared once.
 */
export function continuationReader(
  db: DatabaseSync,
): (read: "parents" | "children", endpoint: string) => LinkCandidate[] {
  const statements = { parents: db.prepare(LINK_READS.parents), children: db.prepare(CONTINUATIONS_READ) };
  return (read, endpoint) => [...(statements[read].iterate(endpoint, 0) as IterableIterator<LinkCandidate>)];
}

export type ContinuationRow = {
  walk_seq: number;
  session_id: string;
  related_session_id: string;
};

/** The live `continues` links the Sessions of a list made and received, each side in a statement of its own. */
export function readContinuationsOf(db: DatabaseSync, sessionIds: readonly string[]): ContinuationRow[] {
  const list = idListJson(sessionIds);
  return SIDES.flatMap(
    ({ side, index }) =>
      db
        .prepare(
          `SELECT l.walk_seq, l.session_id, l.related_session_id FROM ${byIdList(index, "l")} ON l.${side} = ids.value
           WHERE l.relation = 'continues' AND ${LIVE_LINK_SQL("l")}`,
        )
        .all(list) as ContinuationRow[],
  );
}

/**
 * The live links of the page's anchors, each after its own `after`, in (list place, `walk_seq`) order, pulled one row
 * at a time across the four ranges of `all`: four statements however many anchors, none for an empty list.
 * `limit` is the rows the caller can still decide plus one. Each range's rows come out as the caller takes them, and
 * every row taken is one the caller decides and charges to its meter, so a range has pulled at most the rows taken
 * from it plus one head: at most `meter + 1`. With `meter` rows there would be no telling a range that ended from one
 * with more.
 */
export function anchoredLinkCandidates(anchors: PageAnchors, limit: number): AnchoredLinks {
  const ranges = ANCHORED_LINK_READS.map((sql) => anchors.iterate<AnchoredLinkCandidate>(sql, limit));
  const merged = mergedInKeyOrder(ranges, (a, b) => a.anchor - b.anchor || a.walk_seq - b.walk_seq);
  let head: AnchoredLinkCandidate | undefined;
  let ended = false;
  return {
    peek() {
      if (head === undefined && !ended) {
        const next = merged.next();
        if (next.done) ended = true;
        else head = next.value;
      }
      return head;
    },
    take() {
      head = undefined;
    },
  };
}

/**
 * K_link, the candidates a page of links (a Session's links, the timeline's link rows) may decide: its meter is
 * `max(limit, LINK_CANDIDATE_METER)`, not the sum, so a run of ineligible links shorter than it leaves no page empty.
 * A request's link work is at most `max(limit, K_link) * c`, c the cost of one candidate (row and decision): measured
 * 3.1 to 3.6 µs with Node 26.15.1 on a 2.1 GHz cloud Xeon, so about 7 ms at most.
 */
export const LINK_CANDIDATE_METER = 2_000;

/** The `limit` of a read that wants every row the meter allows: no row limit, only the request's meter bounds it. */
export const METER_ONLY = Number.POSITIVE_INFINITY;

/**
 * Reads `stream` until `limit` rows are accepted or `meter` is spent, deciding each raw row with `accept` (an item, or
 * undefined to pass it over). Every raw row decided costs one from the meter, accepted or not. Then it pulls one more
 * row without deciding on it, only to tell "ended" from "more"; that row is read again by the next call. On a meter
 * already spent it reads nothing ("not_read"). So a call reads at most `meter.remaining + 1` raw rows, and "more" means
 * at least one row was decided. Neither bound has a default: the caller derives both from its own limits
 * (`LINK_CANDIDATE_METER` is the one constant among them; `limit` is METER_ONLY when only the meter bounds the read). An accepted item counts toward `limit` unless `counts` says it does
 * not: a caller keeps items it can name before reading (and has paid for in its meter) without letting them fill the
 * limit. The stream is closed before it returns.
 */
export function readBounded<Row, Item>(
  stream: Iterator<Row>,
  options: {
    accept: (row: Row) => Item | undefined;
    limit: number;
    meter: ReadMeter;
    counts?: (item: Item) => boolean;
  },
): BoundedRead<Row, Item> {
  if (!(options.limit >= 1)) throw new RangeError("A bounded read accepts at least one row.");
  const items: Item[] = [];
  try {
    if (options.meter.remaining <= 0) return { state: "not_read", items };
    let last: Row | undefined;
    let counted = 0;
    while (counted < options.limit && options.meter.remaining > 0) {
      const next = stream.next();
      if (next.done) return { state: "ended", items, last };
      options.meter.remaining -= 1;
      last = next.value;
      const item = options.accept(next.value);
      if (item === undefined) continue;
      items.push(item);
      if (options.counts?.(item) ?? true) counted += 1;
    }
    // The loop decided at least one row: it ran with a limit of at least one and a meter above zero.
    return stream.next().done === true ? { state: "ended", items, last } : { state: "more", items, last: last! };
  } finally {
    stream.return?.();
  }
}

/**
 * The count of live links from the Sessions `s` that `sessions` and `where` select to a live Session of the bound
 * project list. Parameters: the parameters of `sessions`, then the list.
 */
export function liveLinkCountSql(sessions: string, where: string): string {
  return `SELECT COUNT(*) AS count
      FROM ${sessions}
      CROSS JOIN ${throughIndex("idx_session_links_from_walk", "l")} ON l.session_id = s.id
      CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "o")} ON o.id = l.related_session_id
      WHERE ${where} AND ${LIVE_LINK_SQL("l")} AND o.voided_at IS NULL
        AND o.project_id IN (SELECT value FROM json_each(?))`;
}

/**
 * How many live links, either way, a Session has to Sessions of tracked projects: |all pages of its links|. Each side
 * is one range of its live-link index and a key lookup per link, O(links of the Session). Parameters: the Session, twice.
 */
const TRACKED_LINK_COUNT_SQL = `SELECT ${SIDES.map(
  ({ side, other, index }) => `(SELECT COUNT(*) FROM ${throughIndex(index, "l")}
     CROSS JOIN ${throughIndex("idx_sessions_id_project", "s")} ON s.id = l.${other}
     WHERE l.${side} = ? AND ${LIVE_LINK_SQL("l")} AND ${TRACKED_PROJECT_SQL("s")})`,
).join(" + ")} AS count`;

export function countTrackedLinks(db: DatabaseSync, sessionId: string): number {
  return (prepared(db, TRACKED_LINK_COUNT_SQL).get(sessionId, sessionId) as { count: number }).count;
}

/** The Session `s` continues one whose verification failed; the body of an `EXISTS`. */
export const CONTINUES_FAILED_LINK_SQL = `SELECT 1 FROM ${throughIndex("idx_session_links_from_walk", "l")}
               WHERE l.session_id = s.id AND l.relation = 'continues' AND ${LIVE_LINK_SQL("l")}
                 AND (SELECT ${SESSION_VERIFICATION_SQL("continued")} FROM ${throughIndex("sqlite_autoindex_sessions_1", "continued")}
                   WHERE continued.id = l.related_session_id) = 'failed'`;

/** The live links made to the Session `s` by live Sessions, as a scalar subquery's body. */
export const INBOUND_LINK_COUNT_SQL = `SELECT COUNT(*) FROM ${throughIndex("idx_session_links_to_walk", "l")}
           WHERE l.related_session_id = s.id AND ${LIVE_LINK_SQL("l")} AND ${LIVE_SESSION_SQL("l")}`;

/** The Session `s` has a live link, either way, with a Session of a bound id list. Parameters: the list, twice. */
export const LINKED_TO_LISTED_SQL = `EXISTS (
             SELECT 1 FROM json_each(?) c CROSS JOIN ${throughIndex("sqlite_autoindex_session_links_2", "l")}
             WHERE l.session_id = s.id AND l.related_session_id = c.value AND ${LIVE_LINK_SQL("l")}
           )
           OR EXISTS (
             SELECT 1 FROM json_each(?) c CROSS JOIN ${throughIndex("sqlite_autoindex_session_links_2", "l")}
             WHERE l.session_id = c.value AND l.related_session_id = s.id AND ${LIVE_LINK_SQL("l")}
           )`;

/** The live links, either way, of each id of the JSON list `list` with a Session of its own project. */
export function linkedSessionRows(db: DatabaseSync, list: string): Array<{ cited_id: string; other_id: string }> {
  return db
    .prepare(
      `SELECT c.value AS cited_id, l.related_session_id AS other_id
       FROM json_each(?) c CROSS JOIN ${throughIndex("sqlite_autoindex_session_links_2", "l")}
         ON l.session_id = c.value
         CROSS JOIN ${throughIndex("idx_sessions_id_project", "mine")} ON mine.id = c.value
         CROSS JOIN ${throughIndex("idx_sessions_id_project", "other")} ON other.id = l.related_session_id AND other.project_id = mine.project_id
       WHERE ${LIVE_LINK_SQL("l")}
       UNION ALL
       SELECT c.value, l.session_id
       FROM json_each(?) c CROSS JOIN ${throughIndex("idx_session_links_to_walk", "l")}
         ON l.related_session_id = c.value
         CROSS JOIN ${throughIndex("idx_sessions_id_project", "mine")} ON mine.id = c.value
         CROSS JOIN ${throughIndex("idx_sessions_id_project", "other")} ON other.id = l.session_id AND other.project_id = mine.project_id
       WHERE ${LIVE_LINK_SQL("l")}`,
    )
    .all(list, list) as Array<{ cited_id: string; other_id: string }>;
}

/** The pairs of the two id lists joined by a live link, in either direction. */
export function pairedLinks(
  db: DatabaseSync,
  newIds: string,
  citedIds: string,
): Array<{ new_id: string; cited_id: string }> {
  return prepared(
    db,
    `SELECT n.value AS new_id, c.value AS cited_id
         FROM json_each(?) n CROSS JOIN json_each(?) c CROSS JOIN ${throughIndex("sqlite_autoindex_session_links_2", "l")}
           ON l.session_id = n.value AND l.related_session_id = c.value
         WHERE ${LIVE_LINK_SQL("l")}
         UNION
         SELECT n.value, c.value
         FROM json_each(?) n CROSS JOIN json_each(?) c CROSS JOIN ${throughIndex("sqlite_autoindex_session_links_2", "l")}
           ON l.session_id = c.value AND l.related_session_id = n.value
         WHERE ${LIVE_LINK_SQL("l")}`,
  ).all(newIds, citedIds, newIds, citedIds) as Array<{ new_id: string; cited_id: string }>;
}

/** The live `continues` links among the Sessions of the JSON list `sessionIds`. */
export function continuationsAmong(db: DatabaseSync, sessionIds: string): Array<{ later: string; earlier: string }> {
  return prepared(
    db,
    `SELECT l.session_id AS later, l.related_session_id AS earlier
         FROM ${byIdList("idx_session_links_from_walk", "l")} ON l.session_id = ids.value AND l.relation = 'continues'
         WHERE ${LIVE_LINK_SQL("l")} AND l.related_session_id IN (SELECT value FROM json_each(?))`,
  ).all(sessionIds, sessionIds) as Array<{ later: string; earlier: string }>;
}

/** Whether a live `continues` link is made by or to one of the Sessions of the JSON list `sessionIds`. */
export function anyContinuation(db: DatabaseSync, sessionIds: string): boolean {
  const found = (index: "idx_session_links_from_walk" | "idx_session_links_to_walk", own: string) =>
    `EXISTS (SELECT 1 FROM ${byIdList(index, "l")} ON l.${own} = ids.value AND l.relation = 'continues'
      WHERE ${LIVE_LINK_SQL("l")})`;
  const { linked } = prepared(
    db,
    `SELECT ${found("idx_session_links_from_walk", "session_id")}
       OR ${found("idx_session_links_to_walk", "related_session_id")} AS linked`,
  ).get(sessionIds, sessionIds) as { linked: number };
  return linked === 1;
}

export interface ReportWorkEdge {
  parent: string;
  /** NULL for a continuation this report may not show: that it exists is all that is said of it. */
  child: string | null;
}

/** `l` continues one of the reached Sessions, and `s` wrote it. */
const CONTINUING_SQL = `down CROSS JOIN ${throughIndex("idx_session_links_to_walk", "l")}
    ON l.related_session_id = down.id AND l.relation = 'continues' AND ${LIVE_LINK_SQL("l")}
  CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = l.session_id`;
/** `s` may be shown in this report (`?2`): its project is tracked and is the report's. */
const SHOWN_SQL = `${TRACKED_PROJECT_SQL("s")} AND (?2 IS NULL OR s.project_id = ?2)`;

// The walk goes through shown Sessions only; the last select also answers, without its id, each continuation that is
// not shown, and those links count against the limit with the others.
const EDGES_SQL = `WITH RECURSIVE down(id) AS (
    SELECT value FROM json_each(?1)
    UNION
    SELECT l.session_id FROM ${CONTINUING_SQL} AND ${SHOWN_SQL}
    LIMIT ?3
  )
  SELECT l.related_session_id AS parent, CASE WHEN ${SHOWN_SQL} THEN l.session_id END AS child FROM ${CONTINUING_SQL}
  LIMIT ?3`;

/**
 * The `continues` links that lead from the seeds to later Sessions, a void one included because what continues it still
 * continues the work, and one whose Session is not shown with no `child`. At most `limit` of them, and of the Sessions
 * they reach.
 */
export function readReportWorkEdges(
  db: DatabaseSync,
  seeds: readonly string[],
  projectId: string | undefined,
  limit: number,
): ReportWorkEdge[] {
  return db.prepare(EDGES_SQL).all(idListJson(seeds), projectId ?? null, limit) as unknown as ReportWorkEdge[];
}
