import type { DatabaseSync } from "node:sqlite";
import type { SessionLinkRelation } from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { mergedInKeyOrder } from "./keyset.js";
import { LIVE_LINK_SQL } from "./validity.js";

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

/** The anchored links still to be read: the next one without taking it, taking it, and closing the statements. */
export interface AnchoredLinks {
  peek(): AnchoredLinkCandidate | undefined;
  take(): void;
  close(): void;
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

const NO_ANCHORED_LINKS: AnchoredLinks = { peek: () => undefined, take: () => undefined, close: () => undefined };

/**
 * One link range with its other Session and that Session's project. The project's name and status are scalar
 * subqueries on its primary key: a single-table key equality, which SQLite plans without statistics. As a LEFT JOIN,
 * after ANALYZE of a file with few projects the planner scanned the projects table once per link. The other Session is
 * read through its primary key by name: with statistics claiming one row per table, a LEFT JOIN on it scanned the
 * Sessions table once per link.
 */
function range([index, relation]: LinkRange): string {
  const { side, other } = SIDES[index];
  return `SELECT l.walk_seq, l.relation, ${index} AS direction, s.id AS other_id, s.walk_seq AS other_walk_seq, s.title,
       s.started_at, s.completed_at, s.voided_at,
       s.project_id,
       (SELECT p.name FROM projects p WHERE p.id = s.project_id) AS project_name,
       (SELECT p.status FROM projects p WHERE p.id = s.project_id) AS project_status
  FROM session_links l
  LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = l.${other}
 WHERE l.${side} = ? AND l.relation = '${relation}' AND ${LIVE_LINK_SQL("l")} AND l.walk_seq > ?`;
}

/**
 * One range for a list of anchor Sessions, in (list place, `walk_seq`) order through the range's own index. Only
 * `ORDER BY a.rowid` (the list order) is declared: adding `l.walk_seq` costs a temporary B-tree over every anchor's
 * links, so the order within an anchor comes from the index range (`throughIndex` names it, so a missing index fails
 * instead of reading another way) and `inAnchorOrder` checks it. Parameters: the anchor IDs as a JSON array, after, the
 * row limit.
 */
function anchoredRange([index, relation]: LinkRange): string {
  const { side, other, index: name } = SIDES[index];
  return `SELECT a.key AS anchor, l.walk_seq, l.relation, ${index} AS direction, s.id AS other_id,
       s.walk_seq AS other_walk_seq, s.started_at, s.completed_at, s.voided_at, s.project_id
  FROM json_each(?1) a
  CROSS JOIN ${throughIndex(name, "l")}
  LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = l.${other}
 WHERE l.${side} = a.value AND l.relation = '${relation}' AND ${LIVE_LINK_SQL("l")} AND l.walk_seq > ?2
 ORDER BY a.rowid LIMIT ?3`;
}

/**
 * Throws when a range's rows leave (anchor, `walk_seq`) order. SQL does not promise the order within an anchor without
 * an ORDER BY on it, and the merge would silently build a wrong page from unordered input: this makes it loud.
 */
function inAnchorOrder(stream: Iterator<AnchoredLinkCandidate>): Iterator<AnchoredLinkCandidate> {
  let previous: AnchoredLinkCandidate | undefined;
  return {
    next() {
      const result = stream.next();
      if (!result.done) {
        const row = result.value;
        if (
          previous !== undefined &&
          (row.anchor < previous.anchor || (row.anchor === previous.anchor && row.walk_seq <= previous.walk_seq))
        )
          throw new Error("An anchored link range left its key order.");
        previous = row;
      }
      return result;
    },
    return() {
      return stream.return?.() ?? { done: true, value: undefined };
    },
  };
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
 * The ranges of the `all` read for a list of anchor Sessions, one statement each. @internal test-only: exported for the
 * plan test and the VM-step bench.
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
  return db.prepare(LINK_READS[read]).iterate(...linkReadParameters(read, endpoint, after)) as Iterator<LinkCandidate>;
}

/**
 * The live links of the Sessions `anchorIds` after position `after`, in (list place, `walk_seq`) order, pulled one row
 * at a time across the four ranges of `all` (four statements, however many anchors). Preconditions: `after` applies to
 * every anchor, so a caller passes a non-zero `after` only with one anchor; `limit` is the rows the caller can still
 * decide plus one, which tells "ended" from "more"; the list holds only Sessions the page can list. A range stops at
 * `limit` rows, so a consumer that stops has pulled its rows and at most one head per range.
 */
export function anchoredLinkCandidates(
  db: DatabaseSync,
  anchorIds: readonly string[],
  after: number,
  limit: number,
): AnchoredLinks {
  if (anchorIds.length === 0) return NO_ANCHORED_LINKS;
  const anchors = JSON.stringify(anchorIds);
  const ranges = ANCHORED_LINK_READS.map((sql) =>
    inAnchorOrder(db.prepare(sql).iterate(anchors, after, limit) as Iterator<AnchoredLinkCandidate>),
  );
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
    close() {
      merged.return();
      // A merge that never started runs no `finally`.
      for (const range of ranges) range.return?.();
    },
  };
}

/** The `limit` of a read that wants every row the meter allows: no row limit, only the request's meter bounds it. */
export const METER_ONLY = Number.POSITIVE_INFINITY;

/**
 * Reads `stream` until `limit` rows are accepted or `meter` is spent, deciding each raw row with `accept` (an item, or
 * undefined to pass it over). Every raw row decided costs one from the meter, accepted or not. Then it pulls one more
 * row without deciding on it, only to tell "ended" from "more"; that row is read again by the next call. On a meter
 * already spent it reads nothing ("not_read"). So a call reads at most `meter.remaining + 1` raw rows, and "more" means
 * at least one row was decided. Neither bound has a default: the caller derives both from its own limits (`limit` is
 * METER_ONLY when only the meter bounds the read). An accepted item counts toward `limit` unless `counts` says it does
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
