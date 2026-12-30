/** The update requests of Knowledge pages in an imported file: `knowledge-page-requests.ts` answers the ones here. */
import type { ProjectDataCarriedTable, ProjectDataRow } from "@work-intelligence/core";

/** The first schema that stores each update request as a row (migration 94). */
const REQUEST_ROWS_SCHEMA_VERSION = 94;

/**
 * Two copies of one request: answered here or there is answered, and of two answers the smaller stands, so the merge
 * min(a, b), with no answer the largest, is commutative, associative and idempotent. Undefined when they are not the same request.
 */
export function mergePageRequest(current: ProjectDataRow, theirs: ProjectDataRow): "keep" | "newer" | undefined {
  const same = (["page_id", "project_id", "requested_at"] as const).every(
    (column) => current[column] === theirs[column],
  );
  if (!same) return undefined;
  const [here, there] = [current.answered_by ?? null, theirs.answered_by ?? null];
  return there !== null && (here === null || there < here) ? "newer" : "keep";
}

/**
 * Reads the one request each page of an older file carries into a row, as migration 94 does with a stored page. The id
 * says the page and the time alone, so every computer that held the request makes the same row of it.
 */
export function convertFilePageRequests(
  schemaVersion: number,
  tables: Record<ProjectDataCarriedTable, ProjectDataRow[]>,
): void {
  if (schemaVersion >= REQUEST_ROWS_SCHEMA_VERSION) return;
  tables.knowledge_page_update_requests = tables.knowledge_pages.flatMap((page) => {
    const requestedAt = page.update_requested_at;
    if (typeof requestedAt !== "string" || requestedAt === "") return [];
    return {
      id: `page:${String(page.id)}:${requestedAt}`,
      page_id: page.id!,
      project_id: page.project_id!,
      requested_at: requestedAt,
      answered_by: null,
    };
  });
}
