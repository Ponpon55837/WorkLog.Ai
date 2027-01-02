/**
 * What the lists of Knowledge pages read (#659): the pages by their last save, the pages that need an update, and the
 * pages an Agent review touches.
 * None reads what a page's sections say, only whether those of a page that needs a source check can be read: what a list
 * says of a page is its row in the `knowledge_page_state` projection, and a total is a stored count, so a list costs its
 * own rows whatever the project holds.
 */
import type { DatabaseSync } from "node:sqlite";
import {
  combineCompleteness,
  COMPLETE,
  KEYSET_CURSOR_SHAPES,
  type Completeness,
  type ContextResult,
  type KnowledgePageCursorListResult,
  type KnowledgePageStatus,
  type KnowledgePageSummary,
} from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { hasUnreadableSections } from "./knowledge-page-row.js";
import { HAS_REQUEST_SQL, NEWEST_REQUEST_SQL, REQUESTED_PAGES_SQL } from "./knowledge-page-requests.js";
import { prepared } from "./prepared-statements.js";
import { KNOWLEDGE_PAGE_STATE, somePageWaitsNow } from "./projector/knowledge-page-state.js";
import { catchUpForRead, projectionReadState } from "./projector/read-gate.js";
import type { ProjectsAsked } from "./projector/projector.js";
import { runKeyset, type KeysetRefusal, type KeysetSpec } from "./query/keyset.js";
import { byIdList, idListJson, PROJECT_NUMBER_SQL } from "./query/single-candidate.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { storedCaseSql } from "./stored-cell-sql.js";
import { CELLS } from "./stored-cells.js";

/** How many pages that need an update a context names, beside the total of all of them. */
const WAITING_PAGES_SHOWN = 10;

/** A page of a list that does not order by the save, and does not give it. */
type WaitingPage = Omit<KnowledgePageSummary, "savedAt">;

interface WaitingPages {
  items: WaitingPage[];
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
  /** Nobody can read its sections, so `cites` is not known. Such a page always waits. */
  unreadable: boolean;
}

interface PageRow {
  id: string;
  project_id: string;
  slug: string;
  title: string;
  version: number;
  update_requested_at: string | null;
}

interface SummaryRow extends PageRow {
  saved_at: number;
  walk_seq: number;
  seen: number | null;
  late: number;
  stale: number;
  readable: number;
  sections_unreadable: number;
  basis_unreadable: number;
}

/** What the reader of a list may use: see `ProjectionReadState`. */
interface Standing {
  readonly readable: boolean;
  readonly state: Completeness;
}

const PAGES_BY_SAVED: KeysetSpec<SummaryRow> = {
  ...KEYSET_CURSOR_SHAPES.pagesList,
  class: "display",
  columns: [
    { sql: "st.saved_at", direction: "desc", kind: "integer", read: (row) => row.saved_at },
    { sql: "st.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: 20,
  maxLimit: 100,
};

/** Only a page that needs a source check is asked: one with a text nobody can read always does. */
const unreadableSql = (column: "sections_json" | "review_basis_json") =>
  `(st.stale = 1 AND ${storedCaseSql(`k.${column}`, CELLS.knowledge_pages[column], { value: "0", absent: "0", unreadable: "1" })})`;
// The columns before the sections in the row, and the rest from the state.
const PAGE_NAME_COLUMNS = "k.id, k.project_id, k.slug, k.title, k.version";
const SUMMARY_COLUMNS = `${PAGE_NAME_COLUMNS}, ${NEWEST_REQUEST_SQL("k.id")} AS update_requested_at`;
const STATE_COLUMNS = `st.saved_at, st.walk_seq, st.seen, st.late, st.stale, r.readable, ${unreadableSql("sections_json")} AS sections_unreadable,
  ${unreadableSql("review_basis_json")} AS basis_unreadable`;
const PAGE_OF = (id: string) => `CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_pages_1", "k")} ON k.id = ${id}`;
/** Outer joins keep the order written: each is one seek of a primary key. */
const READABLE_OF = "LEFT JOIN knowledge_page_projects r ON r.project = st.project";
const TRACKED_PROJECT_OF = `CROSS JOIN ${throughIndex("ux_projects_walk_seq", "p")} ON p.walk_seq = st.project
              AND p.status = 'tracked'`;
const WAITS = "EXISTS (SELECT 1 FROM knowledge_page_state st WHERE st.page_id = k.id AND st.reason IS NOT NULL)";

/** `counts`: the row of the state, when its numbers are those of the records now. */
function summary(row: PageRow, counts?: SummaryRow): WaitingPage {
  const unreadable: NonNullable<WaitingPage["unreadable"]> = [
    ...(counts?.sections_unreadable === 1 ? (["sections"] as const) : []),
    ...(counts?.basis_unreadable === 1 ? (["reviewBasis"] as const) : []),
  ];
  return {
    id: row.id,
    projectId: row.project_id,
    slug: row.slug,
    title: row.title,
    version: row.version,
    ...(row.update_requested_at === null ? {} : { updateRequestedAt: row.update_requested_at }),
    ...(counts
      ? {
          newSessionCount: counts.seen === null ? 0 : counts.readable - counts.seen,
          lateSessionCount: counts.late,
          needsReview: counts.stale === 1,
          ...(unreadable.length > 0 ? { unreadable } : {}),
        }
      : {}),
  };
}

/** A page without a text has no Sessions to be behind of; the others are told by their count, when it is known. */
function statusOf({ version, newSessionCount }: WaitingPage): KnowledgePageStatus | undefined {
  if (version === 0) return "empty";
  if (newSessionCount === undefined) return undefined;
  return newSessionCount > 0 ? "has_new_data" : "fresh";
}

export class KnowledgePageList {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly readOnly: boolean,
  ) {}

  /** One bounded try to catch up, before the transaction that reads the pages; the readers below only read. */
  public catchUp(): void {
    catchUpForRead(this.db, [{ projection: KNOWLEDGE_PAGE_STATE }], { readOnly: this.readOnly });
  }

  /**
   * The pages of a tracked project, or of every one, last saved first. The state's rows give the order: a page's save
   * time is its version's, which no request and no title moves. Cost: k + 1 index entries and two seeks each; across
   * projects also the entries of projects that are not tracked in between.
   */
  public page(
    projectId: string | undefined,
    { cursor, limit }: { cursor?: string; limit?: number },
  ): Extract<KnowledgePageCursorListResult, { outcome: "knowledge_page_list" }> | KeysetRefusal {
    this.catchUp();
    return this.reading(projectId ? [projectId] : "tracked", ({ readable, state }) => {
      if (!readable) return { outcome: "knowledge_page_list", items: [], completeness: state };
      const index = projectId ? "idx_knowledge_page_state_project_saved" : "idx_knowledge_page_state_saved";
      const listed = runKeyset(
        this.db,
        PAGES_BY_SAVED,
        { filter: { project: projectId ?? null }, cursor, limit },
        (plan) => ({
          sql: `SELECT ${SUMMARY_COLUMNS}, ${STATE_COLUMNS}
            FROM ${throughIndex(index, "st")}
              ${TRACKED_PROJECT_OF}
              ${PAGE_OF("st.page_id")}
              ${READABLE_OF}
            WHERE ${projectId ? `st.project = ${PROJECT_NUMBER_SQL}` : "TRUE"} ${plan.whereSql}
            ${plan.orderBySql} LIMIT ?`,
          parameters: [...(projectId ? [projectId] : []), ...plan.whereParameters],
        }),
      );
      if ("outcome" in listed) return listed;
      const counted = state.state === "complete";
      return {
        outcome: "knowledge_page_list",
        items: listed.items.map((row) => ({
          ...summary(row, counted ? row : undefined),
          savedAt: new Date(row.saved_at).toISOString(),
        })),
        ...(counted ? { totals: this.totals(projectId) } : {}),
        completeness:
          state.state === "pending" ? combineCompleteness(listed.completeness, [state]) : listed.completeness,
      };
    });
  }

  /**
   * The first pages that need an update: the requested ones by the time of their request, then those with a source to
   * check, then those with new work, each longest unsaved first. Cost: `limit` index entries and four seeks each; across
   * projects also the entries of projects that are not tracked in between.
   */
  public waiting(projectId: string | undefined, limit: number): WaitingPages {
    return this.reading(projectId ? [projectId] : "tracked", (standing) => this.waitingIn(standing, projectId, limit));
  }

  /**
   * Whether `waiting` would name a page of the project once the state is caught up: from the rows of the pages where they
   * are current, so that a new Session leaves the count of the project's Sessions to the next reader that shows it. In a
   * project without a page none waits, however far behind the state is, so it is not caught up under the write lock.
   */
  public someWaits(projectId: string): boolean {
    const now = runReadTransaction(this.db, () => somePageWaitsNow(this.db, projectId));
    if (now !== undefined) return now;
    if (!this.hasPage(projectId)) return false;
    this.catchUp();
    return this.waiting(projectId, 1).items.length > 0;
  }

  private hasPage(projectId: string): boolean {
    const page = prepared(
      this.db,
      `SELECT 1 FROM ${throughIndex("idx_knowledge_pages_project_slug", "k")} WHERE k.project_id = ? LIMIT 1`,
    ).get(projectId);
    return page !== undefined;
  }

  /** The pages that need an update as the startup context names them. */
  public pendingRequests(
    projectId: string | undefined,
  ): Pick<ContextResult["pendingRequests"], "knowledgePages" | "morePagesWaiting" | "knowledgePagesCompleteness"> {
    this.catchUp();
    const { items, total, state } = this.waiting(projectId, WAITING_PAGES_SHOWN);
    // Without a total (the state is behind) nothing says how many more there are.
    const omitted = (total ?? items.length) - items.length;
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
          ...(page.unreadable ? { unreadable: page.unreadable } : {}),
        };
      }),
      ...(omitted > 0 ? { morePagesWaiting: omitted } : {}),
      ...(state.state === "complete" ? {} : { knowledgePagesCompleteness: state }),
    };
  }

  /**
   * The first `limit` pages an Agent review touches: those that cite one of the Sessions, by slug, then those that wait.
   * While the state cannot be read, only the requested pages, as `waiting`. `total` counts them all; absent as that of
   * `waiting`.
   */
  public ofReview(
    projectId: string,
    sessionIds: ReadonlySet<string>,
    limit: number,
  ): { pages: ReviewPage[]; total?: number; state: Completeness } {
    return this.reading([projectId], (standing) => {
      const { readable, state } = standing;
      const citing = readable ? this.citing(projectId, sessionIds, limit) : [];
      const cited = new Set(citing.map(({ slug }) => slug));
      const waits = this.waitingIn(standing, projectId, limit);
      const waiting = waits.items.filter(({ slug }) => !cited.has(slug));
      const unread = this.unreadable(projectId, waiting);
      const pages = [
        ...citing.map(({ slug, title, waits }) => ({
          slug,
          title,
          cites: true,
          waits: waits === 1,
          unreadable: false,
        })),
        ...waiting.map(({ slug, title }) => ({ slug, title, cites: false, waits: true, unreadable: unread.has(slug) })),
      ];
      if (waits.total === undefined) return { pages: pages.slice(0, limit), state };
      const { total: citingTotal, waiting: citingWaiting } = citing[0] ?? { total: 0, waiting: 0 };
      // No page of a project that is not tracked counts as waiting, though one that cites may.
      const total = citingTotal + Math.max(0, waits.total - citingWaiting);
      return { pages: pages.slice(0, limit), total, state };
    });
  }

  /** Which of some pages of a project have sections nobody can read: one seek and the text of each. */
  private unreadable(projectId: string, pages: readonly { slug: string }[]): Set<string> {
    const rows = prepared(
      this.db,
      `SELECT k.slug, k.sections_json FROM ${byIdList("idx_knowledge_pages_project_slug", "k")}
         ON k.project_id = ? AND k.slug = ids.value`,
    ).all(idListJson(pages.map(({ slug }) => slug)), projectId) as Array<{ slug: string; sections_json: string }>;
    return new Set(rows.filter((row) => hasUnreadableSections(row.sections_json)).map(({ slug }) => slug));
  }

  /**
   * Which of a project's pages, named by slug, need an update; while the state cannot be read, the requested ones. One
   * seek of the page and one of its row each.
   */
  public waitingOf(projectId: string, slugs: readonly string[]): { slugs: Set<string>; state: Completeness } {
    if (slugs.length === 0) return { slugs: new Set(), state: COMPLETE };
    return this.reading([projectId], ({ readable, state }) => {
      const waits = readable ? WAITS : HAS_REQUEST_SQL("k.id");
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

  /** `waiting`, for a reader whose snapshot has the state. */
  private waitingIn({ readable, state }: Standing, projectId: string | undefined, limit: number): WaitingPages {
    if (!readable) return { items: this.requested(projectId, limit), state };
    const rows = prepared(
      this.db,
      `SELECT ${SUMMARY_COLUMNS}, ${STATE_COLUMNS}
         FROM ${throughIndex(projectId ? "idx_knowledge_page_state_project_waiting" : "idx_knowledge_page_state_waiting", "st")}
           ${TRACKED_PROJECT_OF}
           ${PAGE_OF("st.page_id")}
           ${READABLE_OF}
         WHERE ${projectId ? `st.project = ${PROJECT_NUMBER_SQL} AND ` : ""}st.reason IS NOT NULL
         ORDER BY st.reason, st.at, st.walk_seq LIMIT ?`,
    ).all(...(projectId ? [projectId] : []), limit) as unknown as SummaryRow[];
    const counted = state.state === "complete";
    return {
      items: rows.map((row) => summary(row, counted ? row : undefined)),
      ...(counted ? { total: this.totals(projectId).waiting } : {}),
      state,
    };
  }

  /** Each row with how many pages cite one of the Sessions, and how many of those wait. */
  private citing(projectId: string, sessionIds: ReadonlySet<string>, limit: number) {
    return this.db
      .prepare(
        `SELECT slug, title, waits, COUNT(*) OVER () AS total, SUM(waits) OVER () AS waiting
         FROM (SELECT DISTINCT k.slug, k.title, ${WAITS} AS waits
           FROM ${byIdList("idx_knowledge_page_sources_session", "c")} ON c.session_id = ids.value
             ${PAGE_OF("c.page_id")}
           WHERE k.project_id = ? AND k.version > 0)
         ORDER BY slug LIMIT ?`,
      )
      .all(idListJson(sessionIds), projectId, limit) as Array<{
      slug: string;
      title: string;
      waits: number;
      total: number;
      waiting: number;
    }>;
  }

  /** The requested pages from the requests: a seek per project, its pending requests, and each page's row, sorted. */
  private requested(projectId: string | undefined, limit: number): WaitingPage[] {
    const rows = this.db
      .prepare(
        `SELECT ${PAGE_NAME_COLUMNS}, asked.at AS update_requested_at
         FROM ${REQUESTED_PAGES_SQL(projectId !== undefined)} asked ${PAGE_OF("asked.page_id")}
         ORDER BY asked.at, k.walk_seq LIMIT ?`,
      )
      .all(...(projectId ? [projectId] : []), limit) as unknown as PageRow[];
    return rows.map((row) => summary(row));
  }

  /** The row of the project, or one per tracked project. */
  private totals(projectId: string | undefined): { pages: number; waiting: number } {
    return prepared(
      this.db,
      `SELECT COALESCE(SUM(pages), 0) AS pages, COALESCE(SUM(waiting), 0) AS waiting FROM knowledge_page_counts
         WHERE project IN (SELECT p.walk_seq FROM projects p WHERE p.status = 'tracked' ${projectId ? "AND p.id = ?" : ""})`,
    ).get(...(projectId ? [projectId] : [])) as { pages: number; waiting: number };
  }

  /** One snapshot for the state, the rows and the totals. */
  private reading<T>(projects: ProjectsAsked, read: (standing: Standing) => T): T {
    return runReadTransaction(this.db, () => {
      const { readable, completeness } = projectionReadState(this.db, [{ projection: KNOWLEDGE_PAGE_STATE }], projects);
      return read({ readable, state: completeness });
    });
  }
}
