import type { DatabaseSync } from "node:sqlite";
import { KEYSET_CURSOR_SHAPES, type Completeness, type KnowledgePageVersionSummary } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { decodeCursor } from "./query/cursor-codec.js";
import { firstPageTotal, runKeyset, type KeysetSpec } from "./query/keyset.js";
import { runReadTransaction } from "./sqlite-transaction.js";

const VERSION_PAGE_DEFAULT = 50;
const VERSION_PAGE_MAX = 100;

interface SummaryRow {
  id: string;
  version: number;
  title: string;
  author: KnowledgePageVersionSummary["author"];
  created_at: string;
  walk_seq: number;
}

/**
 * The version list and the previous-version seek read `idx_knowledge_page_versions_list` alone: every column they read
 * is in it, so they never touch a version's row and its sections, whose overflow pages lie in front of `author`,
 * `created_at` and `walk_seq`. The source names the index because the planner otherwise weighs it against the
 * (page_id, version) index by statistics, and statistics of different ages on this table (an index analyzed after the
 * pages grew, or none for the newer index) made it read the rows: about 100 times the bytes for 10% more VM steps.
 */
const VERSIONS_BY_LIST_INDEX = throughIndex("idx_knowledge_page_versions_list", "v");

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
  | { versions: KnowledgePageVersionSummary[]; completeness: Completeness; total?: number }
  | { outcome: "invalid_cursor"; reason: string }
  | { outcome: "not_found" };

/** The version listed right after `version` (the next lower number): one seek in the list index. */
export function readPreviousVersionId(db: DatabaseSync, pageId: string, version: number): string | undefined {
  const row = db
    .prepare(
      `SELECT v.id FROM ${VERSIONS_BY_LIST_INDEX} WHERE v.page_id = ? AND v.version < ?
       ORDER BY v.version DESC, v.walk_seq DESC LIMIT 1`,
    )
    .get(pageId, version) as { id: string } | undefined;
  return row?.id;
}

/** Every stored version of one page, as rows: an imported history may skip numbers. */
export function countPageVersions(db: DatabaseSync, pageId: string): number {
  const counted = db.prepare(`SELECT COUNT(*) AS count FROM ${VERSIONS_BY_LIST_INDEX} WHERE v.page_id = ?`).get(pageId);
  return (counted as { count: number }).count;
}

/**
 * One page of a page's version summaries, from the list index alone. The first page and the number of all versions
 * are of one read transaction; a later page counts nothing. A later page first checks that the row its cursor
 * stood on still has its number; the check and the page are read in one transaction, so a renumbering that commits
 * between them (another process's import) cannot slip past it. When that row is gone because the page itself was
 * deleted after the caller found it, the answer is `not_found`, not a renumbered cursor.
 */
export function readVersionSummaries(
  db: DatabaseSync,
  pageId: string,
  request: { cursor?: string; limit?: number },
): VersionSummaryPage {
  if (request.cursor === undefined) return runReadTransaction(db, () => readSummaryPage(db, pageId, request));
  const decoded = decodeCursor(request.cursor, KEYSET_CURSOR_SHAPES.pageVersions);
  // A cursor that does not decode is refused by the keyset reader without reading a row.
  if (typeof decoded === "string") return readSummaryPage(db, pageId, request);
  const [version, walkSeq] = decoded.values;
  return runReadTransaction(db, () => {
    const row = db
      .prepare("SELECT version FROM knowledge_page_versions WHERE walk_seq = ? AND page_id = ?")
      .get(walkSeq!, pageId) as { version: number } | undefined;
    if (!row && !db.prepare("SELECT 1 AS found FROM knowledge_pages WHERE id = ?").get(pageId)) {
      return { outcome: "not_found" };
    }
    // The version the cursor stood on was renumbered or removed: a resumed walk could skip or repeat versions.
    if (row?.version !== version) return { outcome: "invalid_cursor", reason: "version_renumbered" };
    return readSummaryPage(db, pageId, request);
  });
}

function readSummaryPage(
  db: DatabaseSync,
  pageId: string,
  request: { cursor?: string; limit?: number },
): VersionSummaryPage {
  const page = runKeyset<SummaryRow>(db, PAGE_VERSIONS_BY_VERSION, { ...request, filter: { pageId } }, (plan) => ({
    sql: `SELECT v.id, v.version, v.walk_seq, v.title, v.author, v.created_at
            FROM ${VERSIONS_BY_LIST_INDEX} WHERE v.page_id = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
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
    })),
    completeness: page.completeness,
    ...firstPageTotal(request.cursor, page, () => countPageVersions(db, pageId)),
  };
}
