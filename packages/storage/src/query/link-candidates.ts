import type { DatabaseSync } from "node:sqlite";
import type { SessionLinkRelation } from "@work-intelligence/core";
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
  title: string | null;
  completed_at: string | null;
  voided_at: string | null;
  project_id: string | null;
  project_name: string | null;
  project_status: string | null;
}

/** The raw rows a request may still read. Created by the request and passed to every read it opens. */
export interface ReadMeter {
  remaining: number;
}

export interface BoundedRead<Item> {
  items: Item[];
  /** The `walk_seq` of the last row decided on; the next read starts after it. Undefined when none was decided. */
  lastDecided: number | undefined;
  /** True when the stream has no row after `lastDecided`. */
  ended: boolean;
}

function direction(index: 0 | 1, side: string, other: string): string {
  return `SELECT l.walk_seq, l.relation, ${index} AS direction, s.id AS other_id, s.title, s.completed_at, s.voided_at,
       p.id AS project_id, p.name AS project_name, p.status AS project_status
  FROM session_links l
  LEFT JOIN sessions s ON s.id = l.${other}
  LEFT JOIN projects p ON p.id = s.project_id
 WHERE l.${side} = ? AND ${LIVE_LINK_SQL("l")} AND l.walk_seq > ?`;
}

/**
 * Both directions of a Session's live links after a position, in `walk_seq` order, as one statement. Each branch is a
 * range of its partial index on (side, walk_seq) and its WHERE holds only key terms, so every index entry visited is
 * one row returned: the statement's work is the rows it returns. SQLite merges the two ordered ranges itself (no
 * temporary B-tree). Parameters: endpoint, after, endpoint, after. @internal test-only: exported for the plan and row-conservation tests and the VM-step bench.
 */
export const LINK_CANDIDATES_SQL = `${direction(0, "session_id", "related_session_id")}
UNION ALL
${direction(1, "related_session_id", "session_id")}
ORDER BY walk_seq`;

/**
 * The live links of `endpoint` after `afterSeq`, pulled one row at a time. `walk_seq` is at least 1 (the counter
 * starts at 0 and an insert adds one before it stamps), so 0 is the start.
 */
export function linkCandidates(db: DatabaseSync, endpoint: string, afterSeq = 0): Iterator<LinkCandidate> {
  return db.prepare(LINK_CANDIDATES_SQL).iterate(endpoint, afterSeq, endpoint, afterSeq) as Iterator<LinkCandidate>;
}

/**
 * Reads `stream` until `limit` rows are accepted or `meter` is spent, deciding each raw row with `accept` (an item, or
 * undefined to pass it over). Every raw row decided costs one from the meter, accepted or not. Then it pulls one more
 * row without deciding on it, only to tell "ended" from "more"; that row is read again by the next call. So a call
 * reads at most `meter.remaining + 1` raw rows, and with a meter of at least one it always moves the position. There
 * is no default for either bound: the caller derives both from its own limits. The stream is closed before it returns.
 */
export function readBounded<Row extends { walk_seq: number }, Item>(
  stream: Iterator<Row>,
  options: { accept: (row: Row) => Item | undefined; limit: number; meter: ReadMeter },
): BoundedRead<Item> {
  const items: Item[] = [];
  let lastDecided: number | undefined;
  try {
    while (items.length < options.limit && options.meter.remaining > 0) {
      const next = stream.next();
      if (next.done) return { items, lastDecided, ended: true };
      options.meter.remaining -= 1;
      lastDecided = next.value.walk_seq;
      const item = options.accept(next.value);
      if (item !== undefined) items.push(item);
    }
    return { items, lastDecided, ended: stream.next().done === true };
  } finally {
    stream.return?.();
  }
}
