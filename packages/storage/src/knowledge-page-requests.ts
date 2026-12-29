/**
 * The update requests of Knowledge pages: each is a row, and pending(q) ⟺ q.answered_by IS NULL.
 *
 * An answer names the requests its reader saw, T, and sets `answered_by` for q ∈ T alone, so a request that arrived in
 * between stays. Copies in two databases merge by id, and answered on either side is answered (an observed-remove set).
 */
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { KnowledgePageUpdateRequest } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson, perTrackedProject } from "./query/single-candidate.js";

/** How many requests one read shows, and so how many its answer settles: the oldest, so the rest come up next. */
const REQUESTS_SHOWN = 10;

const REQUEST_REF = 11;

const PENDING_OF = (page: string) => `FROM ${throughIndex("idx_knowledge_page_update_requests_page", "q")}
    WHERE q.page_id = ${page} AND q.answered_by IS NULL`;

/** The time of the newest pending request of `page` (an id column), or NULL: one seek. */
export const NEWEST_REQUEST_SQL = (page: string) =>
  `(SELECT q.requested_at ${PENDING_OF(page)} ORDER BY q.requested_at DESC LIMIT 1)`;

export const HAS_REQUEST_SQL = (page: string) => `EXISTS (SELECT 1 ${PENDING_OF(page)})`;

/** `[[id, requested_at], …]`: the pending requests shown of `page`, oldest first, and one more when there are more. */
export const PENDING_REQUESTS_SQL = (page: string) => `(SELECT json_group_array(json_array(id, requested_at)) FROM (
    SELECT q.id, q.requested_at ${PENDING_OF(page)} ORDER BY q.requested_at, q.id LIMIT ${REQUESTS_SHOWN + 1}))`;

/**
 * The pages with a pending request as rows `(page_id, at)`, `at` their newest: of every tracked project, or with
 * `given` of the one bound project. It reads the pending requests of those projects and no answered one.
 */
export const REQUESTED_PAGES_SQL = (given: boolean) => `(SELECT q.page_id, MAX(q.requested_at) AS at
    FROM ${perTrackedProject("idx_knowledge_page_update_requests_project", "q", given)}
    WHERE q.answered_by IS NULL GROUP BY q.page_id)`;

/** The requests an answer names: by id, or by the reference a review token carries. */
export interface SeenRequests {
  readonly ids?: readonly string[];
  readonly refs?: readonly string[];
}

interface ShownRequests {
  updateRequests?: KnowledgePageUpdateRequest[];
  moreUpdateRequests?: true;
}

/** The name of a request in a review token: 8 bytes of its id's hash, `REQUEST_REF` characters of base64url. */
function requestRef(id: string): string {
  return createHash("sha256").update(id).digest().subarray(0, 8).toString("base64url");
}

/** What a page record says of its requests, from `PENDING_REQUESTS_SQL`. */
export function shownRequests(pendingJson: string): ShownRequests {
  const pending = JSON.parse(pendingJson) as Array<[id: string, requestedAt: string]>;
  if (pending.length === 0) return {};
  return {
    updateRequests: pending.slice(0, REQUESTS_SHOWN).map(([id, requestedAt]) => ({ id, requestedAt })),
    ...(pending.length > REQUESTS_SHOWN ? { moreUpdateRequests: true } : {}),
  };
}

/** The shown requests as a review token carries them. */
export function shownRequestRefs(pendingJson: string): string {
  return (shownRequests(pendingJson).updateRequests ?? []).map(({ id }) => requestRef(id)).join("");
}

/** What `shownRequestRefs` wrote. */
export function isRequestRefs(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length % REQUEST_REF === 0 &&
    value.length <= REQUESTS_SHOWN * REQUEST_REF &&
    /^[\w-]*$/.test(value)
  );
}

export function requestRefsIn(refs = ""): readonly string[] {
  return Array.from({ length: refs.length / REQUEST_REF }, (_, index) =>
    refs.slice(index * REQUEST_REF, (index + 1) * REQUEST_REF),
  );
}

/** The pending request ids of each page that has one. */
export function pendingRequestIds(db: DatabaseSync, pageIds: readonly string[]): Map<string, string[]> {
  const rows = db
    .prepare(
      `SELECT q.page_id, q.id FROM ${byIdList("idx_knowledge_page_update_requests_page", "q")}
         ON q.page_id = ids.value AND q.answered_by IS NULL
       ORDER BY q.page_id, q.requested_at, q.id`,
    )
    .all(idListJson(pageIds)) as Array<{ page_id: string; id: string }>;
  const byPage = new Map<string, string[]>();
  for (const { page_id: pageId, id } of rows) {
    const held = byPage.get(pageId);
    if (held) held.push(id);
    else byPage.set(pageId, [id]);
  }
  return byPage;
}

export function insertRequest(db: DatabaseSync, page: { id: string; projectId: string }, requestedAt: string): void {
  db.prepare(
    "INSERT INTO knowledge_page_update_requests (id, page_id, project_id, requested_at) VALUES (?, ?, ?, ?)",
  ).run(randomUUID(), page.id, page.projectId, requestedAt);
}

/**
 * ∀ q ∈ seen ∩ pending(page): q.answered_by := `answer`. The one place this database answers a request; call it in the
 * write transaction. Returns how many it answered.
 */
export function settleRequests(db: DatabaseSync, pageId: string, seen: SeenRequests = {}, answer: string): number {
  const ids = new Set(seen.ids);
  const refs = new Set(seen.refs);
  if (ids.size + refs.size === 0) return 0;
  const settled = (pendingRequestIds(db, [pageId]).get(pageId) ?? []).filter(
    (id) => ids.has(id) || refs.has(requestRef(id)),
  );
  db.prepare(
    "UPDATE knowledge_page_update_requests SET answered_by = ? WHERE id IN (SELECT value FROM json_each(?))",
  ).run(answer, JSON.stringify(settled));
  return settled.length;
}

/** What `settleRequests` records of an answer that writes no version. */
export function answerWithoutVersion(kind: "checked" | "cancelled"): string {
  return `${kind}:${randomUUID()}`;
}
