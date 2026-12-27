import type { DatabaseSync } from "node:sqlite";
import {
  COMPLETE,
  type InvalidLinkCode,
  type LinkSessionsInput,
  type Page,
  type SessionLinkDirection,
  type SessionLinkRecord,
  type SessionLinkRelation,
} from "@work-intelligence/core";
import type { CursorValue } from "./query/cursor-codec.js";
import {
  clampLimit,
  keysetScope,
  readKeysetCursor,
  resumeCursor,
  type KeysetFilter,
  type KeysetRefusal,
} from "./query/keyset.js";
import { SESSION_LINKS_BY_WALK } from "./query/keyset-specs.js";
import { LINK_CANDIDATE_METER, linkCandidates, readBounded, type LinkCandidate } from "./query/link-candidates.js";
import { runReadTransaction } from "./sqlite-transaction.js";

/** A stored link between two Sessions, in either direction, live or removed. */
export type PairLink = {
  id: string;
  session_id: string;
  relation: SessionLinkRelation;
  removed_at: string | null;
};

/**
 * The read mode of a Session's links page, named in the cursor's filter so a cursor of one eligibility rule cannot
 * continue another (`other_query`): a link to a Session of a tracked project is listed, a voided one flagged.
 */
const DETAIL_MODE = "detail";

/** Why two Sessions cannot be linked, as the sentence of each code. */
export const LINK_REFUSALS: Readonly<Record<InvalidLinkCode, string>> = {
  same_session: "A Session cannot be linked to itself.",
  related_not_found: "The related Session does not exist.",
  related_not_tracked: "The related Session belongs to a project that is not tracked.",
};

function relationSeenFrom(row: Pick<LinkCandidate, "direction" | "relation">): SessionLinkDirection {
  if (row.direction === 0) return row.relation;
  return row.relation === "related" ? "related" : "continued_by";
}

function detailItem(row: LinkCandidate): SessionLinkRecord | undefined {
  if (row.project_status !== "tracked" || row.other_id === null) return undefined;
  return {
    sessionId: row.other_id,
    title: row.title!,
    ...(row.project_name ? { projectName: row.project_name } : {}),
    completedAt: row.completed_at!,
    relation: relationSeenFrom(row),
    ...(row.voided_at ? { voided: true } : {}),
  };
}

/** The live and removed links of a pair, in both directions. */
export function pairLinks(db: DatabaseSync, sessionId: string, relatedSessionId: string): PairLink[] {
  return db
    .prepare(
      `SELECT id, session_id, relation, removed_at FROM session_links
       WHERE (session_id = ? AND related_session_id = ?) OR (session_id = ? AND related_session_id = ?)`,
    )
    .all(sessionId, relatedSessionId, relatedSessionId, sessionId) as PairLink[];
}

/** Whether the live links of the pair already are what `input` asks for. With no relation, any link of the pair is. */
export function answersLinkRequest(live: readonly PairLink[], input: LinkSessionsInput): boolean {
  if (!input.linked) return live.length === 0;
  if (input.relation === undefined) return live.length > 0;
  return live.length === 1 && live[0]!.session_id === input.sessionId && live[0]!.relation === input.relation;
}

/** The pair's live link seen from `sessionId`, its own direction first; undefined when the pair has none. */
export function pairRelation(live: readonly PairLink[], sessionId: string): SessionLinkDirection | undefined {
  const own = live.find((link) => link.session_id === sessionId);
  const link = own ?? live[0];
  return link && relationSeenFrom({ direction: own ? 0 : 1, relation: link.relation });
}

/**
 * One page of a Session's live links to Sessions of tracked projects, in `walk_seq` order (arrival order on this
 * computer; recorded creation order for links from before 1.8), read by `readBounded` from the one candidate statement.
 * The page decides at most `max(limit, LINK_CANDIDATE_METER)` links (its work budget), stops once it holds `limit`, and
 * reads one more to tell the end, so it reads at most that many links plus one however many link to this Session,
 * eligible or not. Past that many links to untracked projects it can hold fewer than `limit` links, or none, and
 * carries a `work_budget` cursor: the walk continues from the last link it decided. The page is one read transaction.
 */
export function readSessionLinks(
  db: DatabaseSync,
  sessionId: string,
  request: { cursor?: string; limit?: number } = {},
): Page<SessionLinkRecord> | KeysetRefusal {
  return runReadTransaction(db, () => {
    const scope = keysetScope(db);
    const filter: KeysetFilter = { sessionId, mode: DETAIL_MODE };
    let from: readonly CursorValue[] | undefined;
    if (request.cursor !== undefined) {
      const values = readKeysetCursor(SESSION_LINKS_BY_WALK, request.cursor, { filter }, scope);
      if ("outcome" in values) return values;
      from = values;
    }
    const limit = clampLimit(SESSION_LINKS_BY_WALK, request.limit);
    const read = readBounded(linkCandidates(db, "all", sessionId, from === undefined ? 0 : (from[0] as number)), {
      accept: detailItem,
      limit,
      meter: { remaining: Math.max(limit, LINK_CANDIDATE_METER) },
    });
    if (read.state === "ended") return { items: read.items, completeness: COMPLETE };
    if (read.state === "not_read") throw new Error("A links page was read with no work budget.");
    return {
      items: read.items,
      completeness: {
        state: "partial",
        reason: read.items.length === limit ? "page_limit" : "work_budget",
        nextCursor: resumeCursor(SESSION_LINKS_BY_WALK, { walk_seq: read.last.walk_seq }, from, { filter }, scope),
      },
    };
  });
}
