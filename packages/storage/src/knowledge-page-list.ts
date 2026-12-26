/**
 * The lists of Knowledge pages (#659): the pages by their last save, and the pages that need an update. Neither reads a
 * page's sections: what a list shows of a page's work is its row in the `knowledge_page_state` projection, and a total
 * is a stored count, so a page of a list costs its rows whatever the project holds.
 */
import type { DatabaseSync } from "node:sqlite";
import { KEYSET_CURSOR_SHAPES, type Completeness } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import type { PagePoint } from "./knowledge-page-progress.js";
import { catchUpForRead, projectionReadState } from "./projector/read-gate.js";
import { countReadable, KNOWLEDGE_PAGE_STATE } from "./projector/knowledge-page-state.js";
import { runKeyset, type KeysetPage, type KeysetRefusal, type KeysetSpec } from "./query/keyset.js";
import { PROJECT_COLUMN_SQL, TRACKED_PROJECT_IDS_SQL } from "./query/single-candidate.js";
import { runReadTransaction } from "./sqlite-transaction.js";

/** How many pages that need an update a context names; it gives the total of the rest. */
export const WAITING_PAGES_SHOWN = 10;

export interface KnowledgePageSummary {
  id: string;
  projectId: string;
  slug: string;
  title: string;
  version: number;
  updatedAt: string;
  updateRequestedAt?: string;
  /** Absent while the state of the page is not known: `state` says why. */
  newSessionCount?: number;
  lateSessionCount?: number;
  needsReview?: boolean;
}

export interface KnowledgePageTotals {
  pages: number;
  waiting: number;
}

export interface KnowledgePageListPage extends KeysetPage<KnowledgePageSummary> {
  /** Absent while the projection cannot be read. */
  totals?: KnowledgePageTotals;
  /** Whether the counts are those of the records now. */
  state: Completeness;
}

export interface WaitingPages {
  items: KnowledgePageSummary[];
  /** Absent while the projection cannot be read; the items are then the requested pages, which are stored facts. */
  total?: number;
  state: Completeness;
}

interface SummaryRow {
  id: string;
  project_id: string;
  slug: string;
  title: string;
  version: number;
  updated_at: string;
  update_requested_at: string | null;
  walk_seq: number;
  seen: number | null;
  late: number | null;
  stale: number | null;
  readable: number | null;
}

const PAGES_BY_SAVED: KeysetSpec<SummaryRow> = {
  ...KEYSET_CURSOR_SHAPES.pagesList,
  class: "display",
  columns: [
    { sql: "k.updated_at", direction: "desc", kind: "timestamp", read: (row) => row.updated_at },
    { sql: "k.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: 20,
  maxLimit: 100,
};

// The columns before the sections in the row, and the rest from the index or the state: no section text is read.
const SUMMARY_COLUMNS = `k.id, k.project_id, k.slug, k.title, k.version, k.updated_at, k.update_requested_at, k.walk_seq`;
const NO_STATE = "NULL AS seen, NULL AS late, NULL AS stale, NULL AS readable";
const STATE_COLUMNS = "st.seen, st.late, st.stale, r.readable";
/** Outer joins, which keep the order written: each side is one seek of a primary key. */
const STATE_OF = (page: string) => `LEFT JOIN knowledge_page_state st ON st.page_id = ${page}
             LEFT JOIN knowledge_page_projects r ON r.project_id = st.project_id`;
const TRACKED = (alias: string) => `${PROJECT_COLUMN_SQL(alias, "status")} = 'tracked'`;

/**
 * R(P), and the readable Sessions of the project after a position that is the page's own: from the state when it is
 * that of the records, else counted from the index.
 */
export function projectCounts(
  db: DatabaseSync,
  projectId: string,
): { readable: number; after(page: PagePlace): number } {
  const { readable, completeness } = projectionReadState(db, [KNOWLEDGE_PAGE_STATE], [projectId]);
  const stored =
    readable && completeness.state === "complete"
      ? (db.prepare("SELECT readable FROM knowledge_page_projects WHERE project_id = ?").get(projectId) as
          { readable: number } | undefined)
      : undefined;
  return {
    readable: stored?.readable ?? countReadable(db, projectId),
    after({ pageId, position }) {
      const page =
        stored &&
        (db.prepare("SELECT seen + late AS passed FROM knowledge_page_state WHERE page_id = ?").get(pageId) as
          { passed: number | null } | undefined);
      return page && page.passed !== null ? stored.readable - page.passed : countReadable(db, projectId, position);
    },
  };
}

export interface PagePlace {
  readonly pageId: string;
  readonly position: PagePoint;
}

/** What the state of a page says of the Sessions its position has passed; nothing unless it is that of the records. */
export function passedCounts(
  db: DatabaseSync,
  projectId: string,
  pageId: string,
): { late: number; apart: number } | undefined {
  const { readable, completeness } = projectionReadState(db, [KNOWLEDGE_PAGE_STATE], [projectId]);
  if (!readable || completeness.state !== "complete") return undefined;
  return db.prepare("SELECT late, apart FROM knowledge_page_state WHERE page_id = ?").get(pageId) as
    { late: number; apart: number } | undefined;
}

function summary(row: SummaryRow): KnowledgePageSummary {
  return {
    id: row.id,
    projectId: row.project_id,
    slug: row.slug,
    title: row.title,
    version: row.version,
    updatedAt: row.updated_at,
    ...(row.update_requested_at === null ? {} : { updateRequestedAt: row.update_requested_at }),
    ...(row.readable === null
      ? {}
      : {
          newSessionCount: row.seen === null ? 0 : row.readable - row.seen,
          lateSessionCount: row.late!,
          needsReview: row.stale === 1,
        }),
  };
}

export class KnowledgePageList {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly readOnly: boolean,
  ) {}

  /**
   * The pages of a tracked project, or of every one, last saved first. Cost: k + 1 index entries, a seek of the page and
   * two of its state each; across projects also the entries of pages of projects that are not tracked in between.
   */
  public page(query: { projectId?: string; cursor?: string; limit?: number }): KnowledgePageListPage | KeysetRefusal {
    return this.reading(query.projectId, (state, readable) => {
      const { projectId } = query;
      const listed = runKeyset(
        this.db,
        PAGES_BY_SAVED,
        { filter: { project: projectId ?? null }, cursor: query.cursor, limit: query.limit },
        (plan) => ({
          sql: `SELECT ${SUMMARY_COLUMNS}, ${readable ? STATE_COLUMNS : NO_STATE}
          FROM ${throughIndex(projectId ? "idx_knowledge_pages_project_saved" : "idx_knowledge_pages_saved", "k")}
            ${readable ? STATE_OF("k.id") : ""}
          WHERE ${projectId ? "k.project_id = ? AND" : ""} ${TRACKED("k")} ${plan.whereSql}
          ${plan.orderBySql} LIMIT ?`,
          parameters: [...(projectId ? [projectId] : []), ...plan.whereParameters],
        }),
      );
      if ("outcome" in listed) return listed;
      return {
        items: listed.items.map(summary),
        completeness: listed.completeness,
        state,
        ...(readable ? { totals: this.totals(projectId) } : {}),
      };
    });
  }

  /**
   * The first pages that need an update: the requested ones by the time of their request, then those with a source to
   * check, then those with new work, each longest unsaved first.
   */
  public waiting(projectId: string | undefined, limit = WAITING_PAGES_SHOWN): WaitingPages {
    return this.reading(projectId, (state, readable) => {
      const scope = projectId ? [projectId] : [];
      const own = (alias: string) => `${projectId ? `${alias}.project_id = ? AND ` : ""}${TRACKED(alias)}`;
      if (!readable) return { items: this.requested(projectId, limit), state };
      const rows = this.db
        .prepare(
          `SELECT ${SUMMARY_COLUMNS}, ${STATE_COLUMNS}
           FROM ${throughIndex(projectId ? "idx_knowledge_waiting_project" : "idx_knowledge_waiting_all", "w")}
             CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_pages_1", "k")} ON k.id = w.page_id
             ${STATE_OF("w.page_id")}
           WHERE ${own("w")} ORDER BY w.reason, w.at, w.walk_seq LIMIT ?`,
        )
        .all(...scope, limit) as unknown as SummaryRow[];
      return {
        items: rows.map(summary),
        total: this.totals(projectId).waiting,
        state,
      };
    });
  }

  /** The requests from their partial index: a seek per project and the requests, sorted. */
  private requested(projectId: string | undefined, limit: number): KnowledgePageSummary[] {
    const rows = this.db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS}, ${NO_STATE}
         FROM ${throughIndex("idx_knowledge_pages_update_requested", "k")}
         WHERE k.update_requested_at IS NOT NULL ${projectId ? "AND k.project_id = ?" : ""} AND ${TRACKED("k")}
         ORDER BY k.update_requested_at, k.walk_seq LIMIT ?`,
      )
      .all(...(projectId ? [projectId] : []), limit) as unknown as SummaryRow[];
    return rows.map(summary);
  }

  /** One row per tracked project, or the one of the project. */
  private totals(projectId: string | undefined): KnowledgePageTotals {
    const from = projectId
      ? "knowledge_page_counts c WHERE c.project_id = ?"
      : `(${TRACKED_PROJECT_IDS_SQL}) t CROSS JOIN knowledge_page_counts c ON c.project_id = t.id`;
    return this.db
      .prepare(`SELECT COALESCE(SUM(c.pages), 0) AS pages, COALESCE(SUM(c.waiting), 0) AS waiting FROM ${from}`)
      .get(...(projectId ? [projectId] : [])) as unknown as KnowledgePageTotals;
  }

  /** One try to catch up, then one snapshot for the state, the rows and the totals. */
  private reading<T>(projectId: string | undefined, read: (state: Completeness, readable: boolean) => T): T {
    catchUpForRead(this.db, [KNOWLEDGE_PAGE_STATE], { readOnly: this.readOnly });
    return runReadTransaction(this.db, () => {
      const { readable, completeness } = projectionReadState(
        this.db,
        [KNOWLEDGE_PAGE_STATE],
        projectId ? [projectId] : "tracked",
      );
      return read(completeness, readable);
    });
  }
}
