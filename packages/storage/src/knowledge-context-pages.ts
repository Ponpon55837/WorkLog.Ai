/** The written Knowledge pages a start-of-work context shows or searches. */
import type { DatabaseSync } from "node:sqlite";
import { KNOWLEDGE_PAGE_DEFAULTS, type KnowledgePageRecord, type KnowledgePageSection } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { isKept, keptCounts } from "./knowledge-page-counts.js";
import { digestKnowledgePages, type KnowledgePageDigests, type LeftOutKnowledgePage } from "./knowledge-page-digest.js";
import {
  citingSections,
  hasUnreadableSections,
  PAGE_BODY_COLUMNS,
  PAGE_COLUMNS,
  pageColumnsSql,
  publicSection,
  shownSections,
  type PageBodyRow,
  type PageRow,
} from "./knowledge-page-row.js";
import { readCitedSources, reviewSectionsOf } from "./knowledge-page-source-review.js";
import { prepared } from "./prepared-statements.js";
import { byIdList, idListJson, TRACKED_PROJECT_IDS_SQL } from "./query/single-candidate.js";
import type { ReadScope } from "./read-scope.js";
import { runReadTransaction } from "./sqlite-transaction.js";

/** Three pages of the longest form fill a digest list. */
const DIGEST_BATCH = 4;
const PAGE_TEXTS = Symbol("knowledge page texts");
const DEFAULT_SLUGS = JSON.stringify(KNOWLEDGE_PAGE_DEFAULTS.map(({ slug }) => slug));
const DEFAULT_ORDER = new Map(KNOWLEDGE_PAGE_DEFAULTS.map(({ slug }, index) => [slug as string, index]));

/** What `KnowledgePageText` is made of, and what tells whether a source changed while the kept state is behind. */
const TEXT_COLUMNS = [
  "id",
  "project_id",
  "slug",
  "title",
  "question",
  "sections_json",
  "version",
  "updated_at",
  "sourced_through",
  "source_marks_json",
] as const satisfies ReadonlyArray<keyof PageRow>;

const PAGE_BODY_COLUMNS_SQL = pageColumnsSql(PAGE_BODY_COLUMNS);
const defaultPlace = (slug: string) => DEFAULT_ORDER.get(slug) ?? DEFAULT_ORDER.size;

/** What a context searches of a page, and whether it has a source to check. */
export interface KnowledgePageText {
  id: string;
  projectId: string;
  slug: string;
  title: string;
  question: string;
  sections: KnowledgePageSection[];
  /** Nobody can read its sections: whether they say what is asked for is not known. */
  unreadable?: Array<"sections">;
  updatedAt: string;
  needsReview: boolean;
}

type PageKey = Pick<PageRow, "id" | "project_id">;
/** What tells whether a source of a page changed while the kept state is behind. */
type PageSourceRow = Pick<PageRow, "id" | "project_id" | "sections_json" | "sourced_through" | "source_marks_json">;

/** The pages of `projectIds`: by project, the default pages in their order, then the others by their creation. */
export function readPagesInOrder<Column extends keyof PageRow>(
  db: DatabaseSync,
  projectIds: readonly string[],
  columns: readonly Column[],
): Array<Pick<PageRow, Column | "project_id" | "slug">> {
  const rows = prepared(
    db,
    `SELECT ${pageColumnsSql(columns)} FROM ${byIdList("idx_knowledge_pages_project_slug", "k")} ON k.project_id = ids.value
       ORDER BY k.project_id, k.created_at ASC, k.slug ASC`,
  ).all(idListJson(projectIds)) as Array<Pick<PageRow, Column | "project_id" | "slug">>;
  return rows.sort(
    (left, right) =>
      left.project_id.localeCompare(right.project_id) || defaultPlace(left.slug) - defaultPlace(right.slug),
  );
}

export function readPagesById(db: DatabaseSync, ids: readonly string[]): PageRow[] {
  return db
    .prepare(
      `SELECT ${pageColumnsSql(PAGE_COLUMNS)} FROM ${byIdList("sqlite_autoindex_knowledge_pages_1", "k")} ON k.id = ids.value`,
    )
    .all(idListJson(ids)) as PageRow[];
}

/**
 * Which of `rows` have a source to check: from the kept state, or from the sources while it is behind, which `sourcesOf`
 * gives. So has one whose sections nobody can read. `isCurrent` is `isKept` of their projects, from a caller that has read it.
 */
export function pagesToReview<Row extends PageKey>(
  db: DatabaseSync,
  rows: readonly Row[],
  sourcesOf: (rows: readonly Row[]) => readonly PageSourceRow[],
  isCurrent?: boolean,
): (row: Row) => boolean {
  const kept = keptCounts(db, rows, isCurrent);
  if (kept) return (row) => kept.get(row.id)?.stale === true;
  const sources = sourcesOf(rows);
  const sections = new Map(sources.map((row) => [row.id, citingSections(row)]));
  const cited = readCitedSources(db, sources, sections);
  const stale = new Set(
    sources
      .filter(
        (row) =>
          hasUnreadableSections(row.sections_json) || reviewSectionsOf(row, sections.get(row.id)!, cited).length > 0,
      )
      .map(({ id }) => id),
  );
  return (row) => stale.has(row.id);
}

function shownText(row: Pick<PageRow, "sections_json">): Pick<KnowledgePageText, "sections" | "unreadable"> {
  const { sections, unreadable } = shownSections(row.sections_json);
  return { sections: sections.map(publicSection), ...(unreadable ? { unreadable } : {}) };
}

export class KnowledgeContextPages {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly readScope: ReadScope,
    private readonly pages: {
      catchUp(): void;
      records(rows: readonly PageBodyRow[], kept?: boolean): KnowledgePageRecord[];
    },
  ) {}

  /**
   * The first pages of a project as far as their text fits, and which did not. Cost: the text of the default pages and
   * the pages shown; when the text is full, also the slugs of the others, through the project's index, and whether each
   * has a source to check (their text is read only while the kept state is behind).
   */
  public digests(projectId: string): KnowledgePageDigests {
    this.pages.catchUp();
    return runReadTransaction(this.db, () => {
      const kept = isKept(this.db, [projectId]);
      return digestKnowledgePages(
        this.inTurn(projectId),
        (shown) => this.pages.records(shown, kept),
        (shown) => this.leftOut(projectId, shown, kept),
      );
    });
  }

  /** The default pages in their order, then the others by the number of their row, read as they are asked for. */
  private *inTurn(projectId: string): Generator<PageBodyRow> {
    yield* prepared(
      this.db,
      `SELECT ${PAGE_BODY_COLUMNS_SQL} FROM ${byIdList("idx_knowledge_pages_project_slug", "k")} ON k.project_id = ? AND k.slug = ids.value
         WHERE k.version > 0 ORDER BY ids.key`,
    ).all(DEFAULT_SLUGS, projectId) as PageBodyRow[];
    const next = prepared(
      this.db,
      `SELECT ${PAGE_BODY_COLUMNS_SQL}, k.walk_seq FROM ${throughIndex("idx_knowledge_pages_project_walk", "k")}
       WHERE k.project_id = ? AND k.walk_seq > ? AND k.version > 0 AND k.slug NOT IN (SELECT value FROM json_each(?))
       ORDER BY k.walk_seq LIMIT ?`,
    );
    let rows: Array<PageBodyRow & { walk_seq: number }>;
    let passed = 0;
    do {
      rows = next.all(projectId, passed, DEFAULT_SLUGS, DIGEST_BATCH) as typeof rows;
      yield* rows;
      passed = rows.at(-1)?.walk_seq ?? passed;
    } while (rows.length === DIGEST_BATCH);
  }

  /** The written pages of a project that are not among `shown`, in the order `inTurn` gives them. */
  private leftOut(projectId: string, shown: readonly PageBodyRow[], kept: boolean): LeftOutKnowledgePage[] {
    const rows = prepared(
      this.db,
      `SELECT k.id, k.project_id, k.slug FROM ${throughIndex("idx_knowledge_pages_project_walk", "k")}
       WHERE k.project_id = ? AND k.version > 0 AND k.id NOT IN (SELECT value FROM json_each(?))
       ORDER BY k.walk_seq`,
    ).all(projectId, idListJson(shown.map(({ id }) => id))) as Array<PageKey & { slug: string }>;
    if (rows.length === 0) return [];
    rows.sort((left, right) => defaultPlace(left.slug) - defaultPlace(right.slug));
    const readSources = (behind: readonly PageKey[]) =>
      readPagesById(
        this.db,
        behind.map(({ id }) => id),
      );
    const needsReview = pagesToReview(this.db, rows, readSources, kept);
    // One nobody can read always waits for a check, so no other page's text is read for the mark.
    const unreadable = new Set(
      readSources(rows.filter(needsReview))
        .filter((page) => hasUnreadableSections(page.sections_json))
        .map(({ id }) => id),
    );
    return rows.map((row) => ({
      slug: row.slug,
      needsReview: needsReview(row),
      ...(unreadable.has(row.id) ? { unreadable: ["sections" as const] } : {}),
    }));
  }

  /** The written pages of a project, or of every tracked one, in the order they are listed. Once per context. */
  public texts(projectId?: string): KnowledgePageText[] {
    const shared = this.readScope.mapOf<KnowledgePageText[]>(PAGE_TEXTS);
    const key = projectId ?? "";
    const held = shared?.get(key);
    if (held) return held;
    this.pages.catchUp();
    const texts = runReadTransaction(this.db, () => {
      const projectIds = projectId
        ? [projectId]
        : (this.db.prepare(TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map(({ id }) => id);
      const rows = readPagesInOrder(this.db, projectIds, TEXT_COLUMNS).filter((row) => row.version > 0);
      const needsReview = pagesToReview(this.db, rows, (behind) => behind);
      return rows.map((row) => ({
        id: row.id,
        projectId: row.project_id,
        slug: row.slug,
        title: row.title,
        question: row.question,
        ...shownText(row),
        updatedAt: row.updated_at,
        needsReview: needsReview(row),
      }));
    });
    shared?.set(key, texts);
    return texts;
  }

  /** These pages in full, by id. */
  public records(ids: readonly string[]): ReadonlyMap<string, KnowledgePageRecord> {
    if (ids.length === 0) return new Map();
    return new Map(this.pages.records(readPagesById(this.db, ids)).map((page) => [page.id, page]));
  }
}
