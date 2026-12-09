import type { DatabaseSync } from "node:sqlite";
import { parseListSearchTerms } from "@work-intelligence/core";
import type {
  CompactKnowledgeItem,
  KnowledgeKind,
  KnowledgeQuery,
  KnowledgeQueryResult,
  KnowledgeRecord,
  KnowledgeSkippedResult,
  KnowledgeStatus,
  PageInfo,
  PolicyDecision,
  ProjectRecord,
} from "@work-intelligence/core";
import {
  LIST_SEARCH_CHARGE_FUNCTION,
  KNOWLEDGE_SEARCH_ROW_BYTES,
  listSearchOverBoundWarning,
  runListSearchScan,
} from "./list-search-scan.js";
import { createPageInfo } from "./pagination.js";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson, givenTrackedProject, perTrackedProjectRow } from "./query/single-candidate.js";

export interface KnowledgeCount {
  count: number;
  truncated: boolean;
}

type KnowledgeRepositoryRow = {
  id: string;
  project_id: string;
  project_name: string | null;
  session_id: string | null;
  idempotency_key: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  tags_json: string;
  references_json: string;
  status: KnowledgeStatus;
  created_at: string;
  updated_at: string;
  applies_to_json?: string | null;
  last_confirmed_at?: string | null;
  last_confirmed_session_id?: string | null;
  supersedes_id?: string | null;
  review_json?: string | null;
};

type CompactKnowledgeRow = {
  id: string;
  project_id: string;
  project_name: string | null;
  kind: KnowledgeKind;
  status: KnowledgeStatus;
  title: string;
  updated_at: string;
  applies_to_count: number;
  needs_review: number;
};

type KnowledgeMapper = (row: KnowledgeRepositoryRow) => KnowledgeRecord;
type KnowledgePage<Row> = { rows: Row[]; pageInfo: PageInfo; warnings: string[]; skippedRecords?: number };
type PageInfoBuilder = (
  pageValue: number | undefined,
  pageSizeValue: number | undefined,
  total: number,
  maxPageSize?: number,
) => PageInfo;

interface KnowledgeRepositoryDependencies {
  listTrackedProjects(): ProjectRecord[];
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
}

const SEARCHED_COLUMNS = ["title", "body", "tags_json", "references_json", "applies_to_json"] as const;
/** octet_length reads the record header, so the text is measured without being loaded. */
const SEARCHED_BYTES = SEARCHED_COLUMNS.map((column) => `COALESCE(octet_length(k.${column}), 0)`).join(" + ");

const RECORD_COLUMNS = "k.*, tracked_project.name AS project_name";
const COMPACT_COLUMNS = `k.id, k.project_id, tracked_project.name AS project_name, k.kind, k.status, k.title, k.updated_at,
  CASE WHEN json_valid(k.applies_to_json) THEN json_array_length(k.applies_to_json) ELSE 0 END AS applies_to_count,
  COALESCE(k.review_json, '') <> '' AS needs_review`;

/**
 * The Knowledge a list reads, through its (project, status, updated_at, walk_seq) index: one tracked project's rows of
 * the asked status are one seek in display order, so a page stops at its LIMIT (`givenTrackedProject`, bound to the
 * project id first); every tracked project's are a seek per project (`perTrackedProjectRow`). Either way the project's
 * row (alias `tracked_project`, for its name) is read once per project, ahead of its Knowledge
 * (docs/architecture.md, "資料庫沒有規劃器統計").
 */
function knowledgeSource(projectId: string | undefined): { from: string; parameters: string[] } {
  const index = "idx_knowledge_project_status_updated_walk";
  return projectId
    ? { from: givenTrackedProject(index, "k"), parameters: [projectId, projectId] }
    : { from: perTrackedProjectRow(index, "k"), parameters: [] };
}

function toCompactKnowledgeItem(row: CompactKnowledgeRow): CompactKnowledgeItem {
  return {
    id: row.id,
    projectId: row.project_id,
    ...(row.project_name ? { projectName: row.project_name } : {}),
    kind: row.kind,
    status: row.status,
    title: row.title,
    updatedAt: row.updated_at,
    ...(row.applies_to_count > 0 ? { appliesToCount: row.applies_to_count } : {}),
    ...(row.needs_review ? { needsReview: true as const } : {}),
  };
}

export class KnowledgeRepository {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly mapKnowledge: KnowledgeMapper,
    private readonly buildPageInfo: PageInfoBuilder = createPageInfo,
    private readonly dependencies: KnowledgeRepositoryDependencies,
  ) {}

  public search(options: KnowledgeQuery = {}): KnowledgeQueryResult | KnowledgeSkippedResult {
    return this.searchRows(options, RECORD_COLUMNS, this.mapKnowledge);
  }

  public searchCompact(
    options: KnowledgeQuery = {},
  ): KnowledgeQueryResult<CompactKnowledgeItem> | KnowledgeSkippedResult {
    return this.searchRows(options, COMPACT_COLUMNS, toCompactKnowledgeItem);
  }

  private searchRows<Row, Item>(
    options: KnowledgeQuery,
    columns: string,
    map: (row: Row) => Item,
  ): KnowledgeQueryResult<Item> | KnowledgeSkippedResult {
    let scopedProject: ProjectRecord | undefined;
    let projectId = options.projectId;

    if (options.projectRoot) {
      const decision = this.dependencies.checkProjectRoot(options.projectRoot);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectRoot: decision.canonicalRoot,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project recording is not enabled.",
        };
      }
      scopedProject = decision.project;
      projectId = decision.project.id;
    }

    if (projectId) {
      const decision = this.dependencies.checkProjectById(projectId);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectRoot: decision.canonicalRoot,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project recording is not enabled.",
        };
      }
      scopedProject = decision.project;
      projectId = decision.project.id;
    }

    const { where, parameters, terms, warnings } = this.whereClause(options);
    const pageSize = options.pageSize ?? options.limit ?? 50;
    const trackedProjects = this.dependencies.listTrackedProjects();
    const page =
      terms.length > 0
        ? this.searchTextPage<Row>(columns, where, parameters, options.page, pageSize, projectId)
        : this.searchPage<Row>(columns, where, parameters, options.page, pageSize, projectId);
    const allWarnings = [...warnings, ...page.warnings];
    const skipped = page.skippedRecords ?? 0;
    return {
      outcome: "knowledge",
      project: scopedProject,
      projects: scopedProject ? [scopedProject] : trackedProjects,
      items: page.rows.map(map),
      pageInfo: page.pageInfo,
      ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
      ...(skipped > 0 ? { searchSkippedRecords: skipped } : {}),
    };
  }

  public count(options: KnowledgeQuery & { status: KnowledgeStatus }): KnowledgeCount {
    const { where, parameters, terms } = this.whereClause(options);
    const source = knowledgeSource(options.projectId);
    const countWhere = () =>
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS count
             FROM ${source.from}
             WHERE ${where}`,
          )
          .get(...source.parameters, ...parameters) as { count: number }
      ).count;
    if (terms.length === 0) return { count: countWhere(), truncated: false };
    const { value, scan } = runListSearchScan(this.db, 1, countWhere, KNOWLEDGE_SEARCH_ROW_BYTES);
    return { count: value, truncated: scan.overBound > 0 };
  }

  private searchPage<Row>(
    columns: string,
    where: string,
    parameters: Array<string | number>,
    page: number | undefined,
    pageSize: number,
    projectId: string | undefined,
  ): KnowledgePage<Row> {
    const source = knowledgeSource(projectId);
    const total = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM ${source.from}
           WHERE ${where}`,
        )
        .get(...source.parameters, ...parameters) as { count: number }
    ).count;
    const pageInfo = this.buildPageInfo(page, pageSize, total, 200);
    const rows = this.db
      .prepare(
        `SELECT ${columns}
         FROM ${source.from}
         WHERE ${where}
         ORDER BY k.updated_at DESC, k.walk_seq DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...source.parameters, ...parameters, pageInfo.pageSize, (pageInfo.page - 1) * pageInfo.pageSize) as Row[];
    return { rows, pageInfo, warnings: [] };
  }

  private searchTextPage<Row>(
    columns: string,
    where: string,
    parameters: Array<string | number>,
    page: number | undefined,
    pageSize: number,
    projectId: string | undefined,
  ): KnowledgePage<Row> {
    const source = knowledgeSource(projectId);
    const { value: ids, scan } = runListSearchScan(
      this.db,
      1,
      () =>
        (
          this.db
            .prepare(
              `SELECT k.id
             FROM ${source.from}
             WHERE ${where}
             ORDER BY k.updated_at DESC, k.walk_seq DESC`,
            )
            .all(...source.parameters, ...parameters) as Array<{ id: string }>
        ).map((row) => row.id),
      KNOWLEDGE_SEARCH_ROW_BYTES,
    );
    const pageInfo = this.buildPageInfo(page, pageSize, ids.length, 200);
    const pageIds = ids.slice((pageInfo.page - 1) * pageInfo.pageSize, pageInfo.page * pageInfo.pageSize);
    const rows =
      pageIds.length === 0
        ? []
        : (this.db
            .prepare(
              `SELECT ${columns}
               FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
               CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "tracked_project")}
                 ON tracked_project.id = k.project_id
               ORDER BY ids.key`,
            )
            .all(idListJson(pageIds)) as Row[]);
    const truncated = listSearchOverBoundWarning(scan);
    return { rows, pageInfo, warnings: truncated ? [truncated] : [], skippedRecords: scan.overBound };
  }

  /** The conditions on the Knowledge row; its project is the source's (`knowledgeSource`). */
  private whereClause(options: KnowledgeQuery): {
    where: string;
    parameters: Array<string | number>;
    terms: string[];
    warnings: string[];
  } {
    const clauses: string[] = [];
    const parameters: Array<string | number> = [];
    if (options.kind) {
      clauses.push("k.kind = ?");
      parameters.push(options.kind);
    }
    if (options.convention) {
      clauses.push("k.convention_confirmed_at IS NOT NULL AND k.convention_confirmed_at <> ''");
    }
    const status = options.status ?? "active";
    if (status) {
      clauses.push("k.status = ?");
      parameters.push(status);
    }
    // instr(LOWER(x), term) > 0 is LIKE '%term%' with wildcards escaped (LIKE folds ASCII only), without LIKE's
    // re-match from every stored position.
    const { terms, warnings } = parseListSearchTerms(options.query?.trim() || options.q?.trim() || "");
    if (terms.length > 0) {
      // The charge sits in a CASE WHEN condition, which SQLite evaluates left to right and short-circuits; in a THEN
      // branch the OR was computed as a value and every column was searched.
      const termClauses = terms.map(
        () =>
          `CASE WHEN ${LIST_SEARCH_CHARGE_FUNCTION}(${SEARCHED_BYTES})
             AND (${SEARCHED_COLUMNS.map((column) => `instr(LOWER(k.${column}), ?) > 0`).join(" OR ")}) THEN 1 ELSE 0 END`,
      );
      clauses.push(`(${termClauses.join(" AND ")})`);
      for (const term of terms) parameters.push(...SEARCHED_COLUMNS.map(() => term));
    }
    return { where: clauses.join(" AND ") || "1", parameters, terms, warnings };
  }
}
