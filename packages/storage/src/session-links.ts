import type { DatabaseSync } from "node:sqlite";
import {
  COMPLETE,
  type Completeness,
  type FinalizeLinkRefusal,
  type InvalidLinkCode,
  type LinkSessionsInput,
  type CountedPage,
  type SessionLinkDirection,
  type SessionLinkRecord,
  type SessionLinkRelation,
  type VerificationUpdateSource,
} from "@work-intelligence/core";
import type { CursorValue } from "./query/cursor-codec.js";
import {
  clampLimit,
  firstPageTotal,
  keysetScope,
  readKeysetCursor,
  resumeCursor,
  type KeysetFilter,
  type KeysetRefusal,
} from "./query/keyset.js";
import { SESSION_LINKS_BY_WALK } from "./query/keyset-specs.js";
import {
  countTrackedLinks,
  LINK_CANDIDATE_METER,
  linkCandidates,
  readBounded,
  type LinkCandidate,
} from "./query/link-candidates.js";
import { isDecidedLink, isLiveLink } from "./query/validity.js";
import { decidedLink, removedLink, type LinkRow } from "./session-link-merge.js";
import { runReadTransaction } from "./sqlite-transaction.js";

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

/** The pair's link seen from `sessionId`; undefined when it has none, or a removed one. */
export function pairRelation(link: LinkRow | undefined, sessionId: string): SessionLinkDirection | undefined {
  if (!link || !isLiveLink(link)) return undefined;
  return relationSeenFrom({ direction: link.session_id === sessionId ? 0 : 1, relation: link.relation });
}

/** What stands between the pair's row and the link a finalize names; undefined when they say the same. */
export function linkRefusal(
  kept: LinkRow,
  sessionId: string,
  asked: SessionLinkRelation,
): FinalizeLinkRefusal | undefined {
  const relation = pairRelation(kept, sessionId);
  if (relation === undefined) return { code: "removed_by_person" };
  return relation === asked ? undefined : { code: "linked_otherwise", relation };
}

/** What `input` writes over the pair's stored link; undefined when the pair already stands as asked. */
export function requestedLink(
  stored: LinkRow | undefined,
  input: LinkSessionsInput,
  source: VerificationUpdateSource,
  now: string,
): LinkRow | undefined {
  const live = stored && isLiveLink(stored) ? stored : undefined;
  if (!input.linked) return live && removedLink(live, now);
  if (live && input.relation === undefined) return undefined;
  const link = {
    session_id: input.sessionId,
    related_session_id: input.relatedSessionId,
    relation: input.relation ?? "related",
    source,
  };
  // The same link a finalize made is written again: now it is decided.
  const alike = live && isDecidedLink(live) && live.session_id === link.session_id && live.relation === link.relation;
  return alike ? undefined : decidedLink(stored, link, now);
}

/**
 * One page of a Session's live links to Sessions of tracked projects, in `walk_seq` order (arrival order on this
 * computer; recorded creation order for links from before 1.8), read by `readBounded` from the one candidate statement.
 * The page decides at most `max(limit, LINK_CANDIDATE_METER)` links (its work budget), stops once it holds `limit`, and
 * reads one more to tell the end, so it reads at most that many links plus one however many link to this Session,
 * eligible or not. Past that many links to untracked projects it can hold fewer than `limit` links, or none, and
 * carries a `work_budget` cursor: the walk continues from the last link it decided. The first page and its total are of
 * one read transaction.
 */
export function readSessionLinks(
  db: DatabaseSync,
  sessionId: string,
  request: { cursor?: string; limit?: number } = {},
): CountedPage<SessionLinkRecord> | KeysetRefusal {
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
    if (read.state === "not_read") throw new Error("A links page was read with no work budget.");
    const completeness: Completeness =
      read.state === "ended"
        ? COMPLETE
        : {
            state: "partial",
            reason: read.items.length === limit ? "page_limit" : "work_budget",
            nextCursor: resumeCursor(SESSION_LINKS_BY_WALK, { walk_seq: read.last.walk_seq }, from, { filter }, scope),
          };
    const page = { items: read.items, completeness };
    return { ...page, ...firstPageTotal(request.cursor, page, () => countTrackedLinks(db, sessionId)) };
  });
}
