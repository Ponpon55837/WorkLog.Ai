import { throughIndex } from "../database-schema.js";

const LIST_INDEXES = {
  report_synthesis_requests: {
    id: "sqlite_autoindex_report_synthesis_requests_1",
    project: "idx_report_synthesis_requests_scope",
    status: "idx_report_synthesis_requests_status",
  },
  metadata_backfill_requests: {
    id: "sqlite_autoindex_metadata_backfill_requests_1",
    project: "idx_metadata_backfill_requests_scope",
    status: "idx_metadata_backfill_requests_status",
  },
} as const;

/**
 * The FROM of a request list (alias `r`), its index picked by the list's filters, not by the planner: a request by
 * its key; one project's requests through the index the project leads, sorted; one status's requests through the
 * status index in requested order, stopping at the limit; otherwise every request, sorted. Every other filter is a
 * check on the request the walk found.
 */
export function requestListFrom(
  table: keyof typeof LIST_INDEXES,
  filters: { requestId?: string; projectId?: string; status?: string },
): string {
  const indexes = LIST_INDEXES[table];
  if (filters.requestId) return throughIndex(indexes.id, "r");
  if (filters.projectId) return throughIndex(indexes.project, "r");
  if (filters.status) return throughIndex(indexes.status, "r");
  return `${table} r NOT INDEXED`;
}
