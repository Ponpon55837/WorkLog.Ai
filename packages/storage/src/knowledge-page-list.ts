/**
 * What the lists of Knowledge pages read (#659): the pages that need an update, and the pages an Agent review touches.
 * Neither reads a page's sections: what a list says of a page is its row in the `knowledge_page_state` projection, and a
 * total is a stored count, so a list costs its own rows whatever the project holds.
 */
import type { DatabaseSync } from "node:sqlite";
import { COMPLETE, type Completeness, type ContextResult, type KnowledgePageStatus } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { KNOWLEDGE_PAGE_STATE } from "./projector/knowledge-page-state.js";
import { catchUpForRead, projectionReadState } from "./projector/read-gate.js";
import type { ProjectsAsked } from "./projector/projector.js";
import { byIdList, idListJson, PROJECT_COLUMN_SQL, TRACKED_PROJECT_IDS_SQL } from "./query/single-candidate.js";
import { runReadTransaction } from "./sqlite-transaction.js";

/** How many pages that need an update a context names, beside the total of all of them. */
const WAITING_PAGES_SHOWN = 10;

/** What a list says of one page. The counts are absent unless they are those of the records now. */
export interface KnowledgePageSummary {
  id: string;
  projectId: string;
  slug: string;
  title: string;
  version: number;
  updateRequestedAt?: string;
  newSessionCount?: number;
  lateSessionCount?: number;
  needsReview?: boolean;
}

interface WaitingPages {
  items: KnowledgePageSummary[];
  /** Absent unless it is that of the records now. */
  total?: number;
  /** While it cannot be read, the items are the requested pages, which are facts. */
  state: Completeness;
}

/** A page an Agent review touches: it cites a reviewed Session, or it needs an update, or both. */
export interface ReviewPage {
  slug: string;
  title: string;
  cites: boolean;
  waits: boolean;
}

interface SummaryRow {
  id: string;
  project_id: string;
  slug: string;
  title: string;
  version: number;
  update_requested_at: string | null;
  seen: number | null;
  late: number | null;
  stale: number | null;
  readable: number | null;
}

/** What the reader of a list may use: see `ProjectionReadState`. */
interface Standing {
  readonly readable: boolean;
  readonly state: Completeness;
}

// The columns before the sections in the row, and the rest from the state: no section text is read.
const SUMMARY_COLUMNS = "k.id, k.project_id, k.slug, k.title, k.version, k.update_requested_at";
const STATE_COLUMNS = "st.seen, st.late, st.stale, r.readable";
const NO_STATE = "NULL AS seen, NULL AS late, NULL AS stale, NULL AS readable";
const PAGE_OF = (id: string) => `CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_pages_1", "k")} ON k.id = ${id}`;
/** Outer joins, which keep the order written: each is one seek of a primary key. */
const STATE_OF = (page: string) => `LEFT JOIN knowledge_page_state st ON st.page_id = ${page}
             LEFT JOIN knowledge_page_projects r ON r.project_id = st.project_id`;
const TRACKED = (alias: string) => `${PROJECT_COLUMN_SQL(alias, "status")} = 'tracked'`;

/** `counted`: the state's numbers are those of the records now. */
function summary(row: SummaryRow, counted: boolean): KnowledgePageSummary {
  return {
    id: row.id,
    projectId: row.project_id,
    slug: row.slug,
    title: row.title,
    version: row.version,
    ...(row.update_requested_at === null ? {} : { updateRequestedAt: row.update_requested_at }),
    ...(counted && row.readable !== null
      ? {
          newSessionCount: row.seen === null ? 0 : row.readable - row.seen,
          lateSessionCount: row.late!,
          needsReview: row.stale === 1,
        }
      : {}),
  };
}

/** A page without a text has no Sessions to be behind of; the others are told by their count, when it is known. */
function statusOf({ version, newSessionCount }: KnowledgePageSummary): KnowledgePageStatus | undefined {
  if (version === 0) return "empty";
  if (newSessionCount === undefined) return undefined;
  return newSessionCount > 0 ? "has_new_data" : "fresh";
}

export class KnowledgePageList {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly readOnly: boolean,
  ) {}

  /** For a read inside a write transaction, which cannot catch up itself: called before it begins. */
  public catchUp(): void {
    catchUpForRead(this.db, [KNOWLEDGE_PAGE_STATE], { readOnly: this.readOnly });
  }

  /**
   * The first pages that need an update: the requested ones by the time of their request, then those with a source to
   * check, then those with new work, each longest unsaved first. Cost: `limit` index entries and four seeks each; across
   * projects also the entries of projects that are not tracked in between.
   */
  public waiting(projectId: string | undefined, limit: number): WaitingPages {
    return this.reading(projectId ? [projectId] : "tracked", ({ readable, state }) => {
      if (!readable) return { items: this.requested(projectId, limit), state };
      const rows = this.db
        .prepare(
          `SELECT ${SUMMARY_COLUMNS}, ${STATE_COLUMNS}
           FROM ${throughIndex(projectId ? "idx_knowledge_page_waiting_project" : "idx_knowledge_page_waiting_all", "w")}
             ${PAGE_OF("w.page_id")}
             ${STATE_OF("w.page_id")}
           WHERE ${projectId ? "w.project_id = ? AND " : ""}${TRACKED("w")}
           ORDER BY w.reason, w.at, w.walk_seq LIMIT ?`,
        )
        .all(...(projectId ? [projectId] : []), limit) as unknown as SummaryRow[];
      const counted = state.state === "complete";
      return {
        items: rows.map((row) => summary(row, counted)),
        ...(counted ? { total: this.waitingTotal(projectId) } : {}),
        state,
      };
    });
  }

  /** The pages that need an update as the startup context names them. */
  public pendingRequests(
    projectId: string | undefined,
  ): Pick<ContextResult["pendingRequests"], "knowledgePages" | "knowledgePagesTotal" | "knowledgePagesCompleteness"> {
    const { items, total, state } = this.waiting(projectId, WAITING_PAGES_SHOWN);
    return {
      knowledgePages: items.map((page) => {
        const status = statusOf(page);
        return {
          slug: page.slug,
          title: page.title,
          ...(status ? { status } : {}),
          ...(page.newSessionCount === undefined ? {} : { newSessionCount: page.newSessionCount }),
          updateRequested: page.updateRequestedAt !== undefined,
          ...(page.needsReview ? { needsReview: true } : {}),
        };
      }),
      ...(total ? { knowledgePagesTotal: total } : {}),
      ...(state.state === "complete" ? {} : { knowledgePagesCompleteness: state }),
    };
  }

  /**
   * The first `limit` pages an Agent review touches: those that cite one of the Sessions, by slug, then those that wait.
   * While the state cannot be read, only the requested pages, as `waiting`.
   */
  public ofReview(
    projectId: string,
    sessionIds: ReadonlySet<string>,
    limit: number,
  ): { pages: ReviewPage[]; state: Completeness } {
    return this.reading([projectId], ({ readable, state }) => {
      const citing = readable ? this.citing(projectId, sessionIds, limit) : [];
      const cited = new Set(citing.map(({ slug }) => slug));
      const waiting = this.waiting(projectId, limit).items.filter(({ slug }) => !cited.has(slug));
      const pages = [
        ...citing.map(({ slug, title, waits }) => ({ slug, title, cites: true, waits: waits === 1 })),
        ...waiting.map(({ slug, title }) => ({ slug, title, cites: false, waits: true })),
      ];
      return { pages: pages.slice(0, limit), state };
    });
  }

  /** Which of a project's pages, named by slug, need an update; while the state cannot be read, the requested ones. One seek of the page and one of its row each. */
  public waitingOf(projectId: string, slugs: readonly string[]): { slugs: Set<string>; state: Completeness } {
    if (slugs.length === 0) return { slugs: new Set(), state: COMPLETE };
    return this.reading([projectId], ({ readable, state }) => {
      const waits = readable
        ? "EXISTS (SELECT 1 FROM knowledge_page_waiting w WHERE w.page_id = k.id)"
        : "k.update_requested_at IS NOT NULL";
      const rows = this.db
        .prepare(
          `SELECT k.slug FROM ${byIdList("idx_knowledge_pages_project_slug", "k")}
             ON k.project_id = ? AND k.slug = ids.value
           WHERE ${waits}`,
        )
        .all(idListJson(slugs), projectId) as Array<{ slug: string }>;
      return { slugs: new Set(rows.map(({ slug }) => slug)), state };
    });
  }

  private citing(projectId: string, sessionIds: ReadonlySet<string>, limit: number) {
    return this.db
      .prepare(
        `SELECT DISTINCT k.slug, k.title,
           EXISTS (SELECT 1 FROM knowledge_page_waiting w WHERE w.page_id = k.id) AS waits
         FROM ${byIdList("idx_knowledge_page_sources_session", "c")} ON c.session_id = ids.value
           ${PAGE_OF("c.page_id")}
         WHERE k.project_id = ? AND k.version > 0 ORDER BY k.slug LIMIT ?`,
      )
      .all(idListJson(sessionIds), projectId, limit) as Array<{ slug: string; title: string; waits: number }>;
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
    return rows.map((row) => summary(row, false));
  }

  /** The row of the project, or one per tracked project. */
  private waitingTotal(projectId: string | undefined): number {
    const from = projectId
      ? "knowledge_page_counts c WHERE c.project_id = ?"
      : `(${TRACKED_PROJECT_IDS_SQL}) t CROSS JOIN knowledge_page_counts c ON c.project_id = t.id`;
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(c.waiting), 0) AS waiting FROM ${from}`)
      .get(...(projectId ? [projectId] : [])) as { waiting: number };
    return row.waiting;
  }

  /** One try to catch up, then one snapshot for the state, the rows and the totals. */
  private reading<T>(projects: ProjectsAsked, read: (standing: Standing) => T): T {
    this.catchUp();
    return runReadTransaction(this.db, () => {
      const { readable, completeness } = projectionReadState(this.db, [KNOWLEDGE_PAGE_STATE], projects);
      return read({ readable, state: completeness });
    });
  }
}
