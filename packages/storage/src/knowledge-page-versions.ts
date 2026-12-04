import type { DatabaseSync } from "node:sqlite";
import {
  COMPLETE,
  KEYSET_CURSOR_SHAPES,
  type Completeness,
  type KnowledgePageVersionSummary,
} from "@work-intelligence/core";
import { decodeCursor } from "./query/cursor-codec.js";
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
  walk_seq: number;
}

/** One page's versions, newest first. */
const PAGE_VERSIONS_BY_VERSION: KeysetSpec<Pick<SummaryRow, "version" | "walk_seq">> = {
  ...KEYSET_CURSOR_SHAPES.pageVersions,
  class: "display",
  columns: [
    { sql: "v.version", direction: "desc", kind: "integer", read: (row) => row.version },
    // `walk_seq` names the row a cursor stood on: an import renumbers `version`, and the reader checks it did not.
    { sql: "v.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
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
  if (request.cursor !== undefined) {
    const decoded = decodeCursor(request.cursor, KEYSET_CURSOR_SHAPES.pageVersions);
    if (typeof decoded !== "string") {
      const [version, walkSeq] = decoded.values;
      const row = db
        .prepare("SELECT version FROM knowledge_page_versions WHERE walk_seq = ? AND page_id = ?")
        .get(walkSeq!, pageId) as { version: number } | undefined;
      // The version the cursor stood on was renumbered or removed: a resumed walk could skip or repeat versions.
      if (row?.version !== version) return { outcome: "invalid_cursor", reason: "version_renumbered" };
    }
  }
  const page = runKeyset<SummaryRow>(db, PAGE_VERSIONS_BY_VERSION, { ...request, filter: { pageId } }, (plan) => ({
    sql: `SELECT v.id, v.version, v.walk_seq, v.title, v.author, v.created_at,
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
export function completenessAfter(
  db: DatabaseSync,
  pageId: string,
  oldestReturned: { version: number; walk_seq: number } | undefined,
): Completeness {
  if (oldestReturned === undefined || oldestReturned.version <= 1) return COMPLETE;
  const nextCursor = cursorForRow(
    PAGE_VERSIONS_BY_VERSION,
    oldestReturned,
    { filter: { pageId } },
    { databaseId: readDatabaseId(db) },
  );
  return { state: "partial", reason: "page_limit", nextCursor };
}
