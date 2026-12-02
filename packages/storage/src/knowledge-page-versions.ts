import type { DatabaseSync } from "node:sqlite";
import type { Completeness, KnowledgePageVersionSummary } from "@work-intelligence/core";
import { COMPLETE } from "@work-intelligence/core";
import { cursorForRow, readDatabaseId, runKeyset, type KeysetSpec } from "./query/keyset.js";

const VERSION_PAGE_DEFAULT = 50;
const VERSION_PAGE_MAX = 100;

interface SummaryRow {
  id: string;
  version: number;
  title: string;
  author: KnowledgePageVersionSummary["author"];
  created_at: string;
  section_count: number;
  content_chars: number;
}

/** One page's versions, newest first. `version` is unique per page, so it is the whole key. */
const PAGE_VERSIONS_BY_VERSION: KeysetSpec<SummaryRow> = {
  name: "page.versions",
  version: 1,
  columns: [{ sql: "v.version", direction: "desc", kind: "integer", read: (row) => row.version }],
  defaultLimit: VERSION_PAGE_DEFAULT,
  maxLimit: VERSION_PAGE_MAX,
};

export type VersionSummaryPage =
  | { versions: KnowledgePageVersionSummary[]; completeness: Completeness }
  | { outcome: "invalid_cursor"; reason: string };

/** Summaries carry sizes computed in SQL, so no section text crosses into Node. */
export function readVersionSummaries(
  db: DatabaseSync,
  pageId: string,
  request: { cursor?: string; limit?: number },
): VersionSummaryPage {
  const page = runKeyset(db, PAGE_VERSIONS_BY_VERSION, { ...request, filter: { pageId } }, (plan) => ({
    sql: `SELECT v.id, v.version, v.title, v.author, v.created_at,
                   json_array_length(v.sections_json) AS section_count, length(v.sections_json) AS content_chars
            FROM knowledge_page_versions v WHERE v.page_id = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
    parameters: [pageId, ...plan.whereParameters],
  }));
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  return {
    versions: page.items.map((row) => ({
      id: row.id,
      version: row.version,
      title: row.title,
      author: row.author,
      createdAt: row.created_at,
      sectionCount: row.section_count,
      contentChars: row.content_chars,
    })),
    completeness: page.completeness,
  };
}

/** Partial with a cursor after the oldest version a read returned while older ones remain; otherwise complete. */
export function completenessAfter(db: DatabaseSync, pageId: string, oldestReturned: number | undefined): Completeness {
  if (oldestReturned === undefined || oldestReturned <= 1) return COMPLETE;
  const nextCursor = cursorForRow(
    PAGE_VERSIONS_BY_VERSION,
    { version: oldestReturned } as SummaryRow,
    { pageId },
    { databaseId: readDatabaseId(db) },
  );
  return { state: "partial", reason: "page_limit", nextCursor };
}
