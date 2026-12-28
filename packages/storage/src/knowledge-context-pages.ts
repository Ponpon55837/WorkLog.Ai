/** The written Knowledge pages a start-of-work context shows or searches. */
import type { DatabaseSync } from "node:sqlite";
import {
  KNOWLEDGE_PAGE_DEFAULTS,
  type KnowledgePageDigest,
  type KnowledgePageRecord,
  type KnowledgePageSection,
} from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { keptCounts } from "./knowledge-page-counts.js";
import { digestKnowledgePages } from "./knowledge-page-digest.js";
import {
  PAGE_BODY_COLUMNS,
  parseStoredSections,
  publicSection,
  type PageBodyRow,
  type PageRow,
} from "./knowledge-page-row.js";
import { readCitedSources, reviewSectionsOf } from "./knowledge-page-source-review.js";
import { byIdList, idListJson, TRACKED_PROJECT_IDS_SQL } from "./query/single-candidate.js";
import type { ReadScope } from "./read-scope.js";
import { runReadTransaction } from "./sqlite-transaction.js";

/** Three pages of the longest form fill a digest list. */
const DIGEST_BATCH = 4;
const PAGE_TEXTS = Symbol("knowledge page texts");
const DEFAULT_SLUGS = JSON.stringify(KNOWLEDGE_PAGE_DEFAULTS.map(({ slug }) => slug));
const DEFAULT_ORDER = new Map(KNOWLEDGE_PAGE_DEFAULTS.map(({ slug }, index) => [slug as string, index]));

const defaultPlace = (slug: string) => DEFAULT_ORDER.get(slug) ?? DEFAULT_ORDER.size;

/** What a context searches of a page, and whether it has a source to check. */
export interface KnowledgePageText {
  id: string;
  projectId: string;
  slug: string;
  title: string;
  question: string;
  sections: KnowledgePageSection[];
  updatedAt: string;
  needsReview: boolean;
}

/** The pages of `projectIds`: by project, the default pages in their order, then the others by their creation. */
export function readPagesInOrder(db: DatabaseSync, projectIds: readonly string[]): PageBodyRow[] {
  const rows = db
    .prepare(
      `SELECT ${PAGE_BODY_COLUMNS} FROM ${byIdList("idx_knowledge_pages_project_slug", "k")} ON k.project_id = ids.value
       ORDER BY k.project_id, k.created_at ASC, k.slug ASC`,
    )
    .all(idListJson(projectIds)) as PageBodyRow[];
  return rows.sort(
    (left, right) =>
      left.project_id.localeCompare(right.project_id) || defaultPlace(left.slug) - defaultPlace(right.slug),
  );
}

export function readPagesById(db: DatabaseSync, ids: readonly string[]): PageRow[] {
  return db
    .prepare(`SELECT k.* FROM ${byIdList("sqlite_autoindex_knowledge_pages_1", "k")} ON k.id = ids.value`)
    .all(idListJson(ids)) as PageRow[];
}

/** Which of `rows` have a source to check: from the kept state, or from the sources while it is behind. */
function pagesToReview(db: DatabaseSync, rows: readonly PageBodyRow[]): (row: PageBodyRow) => boolean {
  const kept = keptCounts(db, rows);
  if (kept) return (row) => kept.get(row.id)?.stale === true;
  const sections = new Map(rows.map((row) => [row.id, parseStoredSections(row.sections_json)]));
  const cited = readCitedSources(db, rows, sections);
  return (row) => reviewSectionsOf(row, sections.get(row.id)!, cited).length > 0;
}

export class KnowledgeContextPages {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly readScope: ReadScope,
    private readonly pages: { catchUp(): void; records(rows: readonly PageBodyRow[]): KnowledgePageRecord[] },
  ) {}

  /** The first pages of a project as far as their text fits. Cost: the default pages and the pages shown. */
  public digests(projectId: string): KnowledgePageDigest[] {
    this.pages.catchUp();
    return runReadTransaction(this.db, () => digestKnowledgePages(this.inTurn(projectId)));
  }

  /** The default pages in their order, then the others by the number of their row, read as they are asked for. */
  private *inTurn(projectId: string): Generator<KnowledgePageRecord> {
    const defaults = this.db
      .prepare(
        `SELECT ${PAGE_BODY_COLUMNS} FROM ${byIdList("idx_knowledge_pages_project_slug", "k")} ON k.project_id = ? AND k.slug = ids.value
         WHERE k.version > 0 ORDER BY ids.key`,
      )
      .all(DEFAULT_SLUGS, projectId) as PageBodyRow[];
    yield* this.pages.records(defaults);
    const next = this.db.prepare(
      `SELECT ${PAGE_BODY_COLUMNS}, k.walk_seq FROM ${throughIndex("idx_knowledge_pages_project_walk", "k")}
       WHERE k.project_id = ? AND k.walk_seq > ? AND k.version > 0 AND k.slug NOT IN (SELECT value FROM json_each(?))
       ORDER BY k.walk_seq LIMIT ?`,
    );
    let rows: Array<PageBodyRow & { walk_seq: number }>;
    let passed = 0;
    do {
      rows = next.all(projectId, passed, DEFAULT_SLUGS, DIGEST_BATCH) as typeof rows;
      yield* this.pages.records(rows);
      passed = rows.at(-1)?.walk_seq ?? passed;
    } while (rows.length === DIGEST_BATCH);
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
      const rows = readPagesInOrder(this.db, projectIds).filter((row) => row.version > 0);
      const needsReview = pagesToReview(this.db, rows);
      return rows.map((row) => ({
        id: row.id,
        projectId: row.project_id,
        slug: row.slug,
        title: row.title,
        question: row.question,
        sections: parseStoredSections(row.sections_json).map(publicSection),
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
