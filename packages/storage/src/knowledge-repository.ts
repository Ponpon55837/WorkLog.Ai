import type { DatabaseSync } from "node:sqlite";
import { parseListSearchTerms } from "@work-intelligence/core";
import type {
  CompactKnowledgeItem,
  KnowledgeCursorQuery,
  KnowledgeCursorResult,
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
  type ListSearchScan,
  widestOverBoundWarning,
} from "./list-search-scan.js";
import { createPageInfo } from "./pagination.js";
import { knowledgeColumns } from "./session-record-codecs.js";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson, givenTrackedProject, perTrackedProjectRow } from "./query/single-candidate.js";
import { keysetFilterOf, runKeysetMerged } from "./query/keyset.js";
import { firstPageTotal } from "./query/bounded-total.js";
import { EXAMINED_ROW_LIMIT } from "./query/examined-rows.js";
import { KNOWLEDGE_BY_UPDATED, type KnowledgeKeyRow } from "./query/keyset-specs.js";
import { projectAsAsked, refusal } from "./policy-helper.js";
import { LIVE_FEEDBACK_SQL } from "./query/validity.js";
import { IN_DOUBT_SQL, type KnowledgeAnswerRow } from "./knowledge-feedback.js";

export interface KnowledgeCount {
  count: number;
  truncated: boolean;
}

type KnowledgeRepositoryRow = KnowledgeAnswerRow & {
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
  supersedes_id?: string | null;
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

/** A row of the Agent's list: its columns and its key. */
type ListedRow<Row> = Row & KnowledgeKeyRow & { listed?: number };

type KnowledgeCursorQueryResult<Item> =
  KnowledgeCursorResult<Item> | KnowledgeSkippedResult | { outcome: "invalid_cursor"; reason: string };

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
  /** The attention list's Knowledge: active, of tracked projects, needing review or possibly stale. */
  inDoubt(projectId?: string): { items: ReadonlyArray<{ id: string }>; unchecked: number };
}

const SEARCHED_COLUMNS = ["title", "body", "tags_json", "references_json", "applies_to_json"] as const;
/** octet_length reads the record header, so the text is measured without being loaded. */
const SEARCHED_BYTES = SEARCHED_COLUMNS.map((column) => `COALESCE(octet_length(k.${column}), 0)`).join(" + ");

const RECORD_COLUMNS = `${knowledgeColumns("k")}, tracked_project.name AS project_name`;
const COMPACT_COLUMNS = `k.id, k.project_id, tracked_project.name AS project_name, k.kind, k.status, k.title, k.updated_at,
  CASE WHEN json_valid(k.applies_to_json) THEN json_array_length(k.applies_to_json) ELSE 0 END AS applies_to_count,
  ${IN_DOUBT_SQL("k")} AS needs_review`;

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
    const scope = this.resolveScope(options);
    if ("outcome" in scope) return scope;
    const { project: scopedProject, projectId } = scope;
    const { where, parameters, terms, warnings, unchecked } = this.whereClause(options, projectId);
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
      ...(unchecked > 0 ? { stalenessUnchecked: unchecked } : {}),
    };
  }

  /**
   * The Agent's list: the same rows and order as `search`, read by keyset (`KNOWLEDGE_BY_UPDATED`). Each project is a
   * seek of its (project, status, updated_at, walk_seq) index and the projects of a read across them are merged lazily,
   * so a page reads the rows `takePage` takes from the merge (`runKeysetMerged`: the page by the lower bounds and its
   * look-ahead row, W of `takePage`; the Agent's list has `exact`, which cuts the page returned to a prefix of them) and
   * one head row per project: O(log N + |W|) per page, |W| <= the limit, O(N + pages) for the whole list. A query's words are tested on the rows the walk passes, so a page stops as soon as it is full
   * instead of first collecting every match. The cursor is bound to the scope, kind, status and words as resolved here.
   */
  public searchByCursor(options: KnowledgeCursorQuery<KnowledgeRecord>): KnowledgeCursorQueryResult<KnowledgeRecord> {
    return this.cursorRows(options, `${RECORD_COLUMNS}, k.walk_seq`, this.mapKnowledge);
  }

  public searchCompactByCursor(
    options: KnowledgeCursorQuery<CompactKnowledgeItem>,
  ): KnowledgeCursorQueryResult<CompactKnowledgeItem> {
    return this.cursorRows(options, `${COMPACT_COLUMNS}, k.walk_seq`, toCompactKnowledgeItem);
  }

  private cursorRows<Row, Item>(
    options: KnowledgeCursorQuery<Item>,
    columns: string,
    map: (row: Row) => Item,
  ): KnowledgeCursorQueryResult<Item> {
    const scope = this.resolveScope(options);
    if ("outcome" in scope) return scope;
    const { project, projectId } = scope;
    const { tests, terms, warnings } = this.listConditions(options, projectId);
    const projects = project ? [project] : this.dependencies.listTrackedProjects();
    const filter = keysetFilterOf({
      projectId,
      kind: options.kind,
      status: options.status ?? "active",
      convention: options.convention,
      possiblyStale: options.possiblyStale || undefined,
      unreported: options.unreported || undefined,
      terms,
    });
    const items = new WeakMap<ListedRow<Row>, Item>();
    const toItem = (row: ListedRow<Row>): Item => {
      const known = items.get(row);
      if (known !== undefined) return known;
      const item = map(row);
      items.set(row, item);
      return item;
    };
    const { budget } = options;
    // F before the rows are read: a search may still add its skipped-records warning, so it is reserved.
    const keysetBudget = budget && {
      capacity:
        budget.capacity -
        budget.frame({
          ...(project ? { project } : {}),
          projects,
          warnings: [...warnings, ...(terms.length > 0 ? [widestOverBoundWarning(KNOWLEDGE_SEARCH_ROW_BYTES)] : [])],
        }),
      weigh: (row: ListedRow<Row>) => budget.weigh(toItem(row)),
      ...(budget.exact ? { exact: (rows: readonly ListedRow<Row>[]) => budget.exact!(rows.map(toItem)) } : {}),
    };
    const status = options.status ?? "active";
    const tested = tests.clauses.length > 0;
    const listed = tests.clauses.join(" AND ") || "1";
    const readPage = () =>
      runKeysetMerged<ListedRow<Row>, string>(
        this.db,
        KNOWLEDGE_BY_UPDATED,
        {
          cursor: options.cursor,
          limit: options.limit,
          filter,
          ...(keysetBudget ? { budget: keysetBudget } : {}),
          ...(tested ? { tests: { limit: EXAMINED_ROW_LIMIT, listed: (row) => row.listed === 1 } } : {}),
        },
        projects.map((each) => each.id),
        (plan, partition) => {
          const source = knowledgeSource(partition);
          if (!tested)
            return {
              sql: `SELECT ${columns} FROM ${source.from}
                    WHERE k.status = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
              parameters: [...source.parameters, status, ...plan.whereParameters],
            };
          // The walk hands over each row examined with its verdict; only a listed row's columns are read, by its key.
          return {
            sql: `SELECT ${columns}, w.updated_at AS updated_at, w.walk_seq AS walk_seq, w.listed AS listed
                  FROM (SELECT k.updated_at, k.walk_seq, k.project_id, (${listed}) IS TRUE AS listed FROM ${source.from}
                    WHERE k.status = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?) w
                  LEFT JOIN ${throughIndex("ux_knowledge_walk_seq", "k")} ON w.listed AND k.walk_seq = w.walk_seq
                  LEFT JOIN ${throughIndex("sqlite_autoindex_projects_1", "tracked_project")}
                    ON w.listed AND tracked_project.id = +w.project_id`,
            parameters: [...tests.parameters, ...source.parameters, status, ...plan.whereParameters],
          };
        },
      );
    const searched = <T>(read: () => T): { value: T; scan?: ListSearchScan } =>
      terms.length > 0 ? runListSearchScan(this.db, 1, read, KNOWLEDGE_SEARCH_ROW_BYTES) : { value: read() };
    const { value: page, scan } = searched(readPage);
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    const source = knowledgeSource(projectId);
    const total =
      options.withTotal && options.cursor === undefined
        ? searched(() =>
            firstPageTotal(this.db, page, {
              sql: `SELECT (${listed}) IS TRUE AS listed FROM ${source.from} WHERE k.status = ?`,
              parameters: [...tests.parameters, ...source.parameters, status],
            }),
          ).value
        : undefined;
    const truncated = scan ? listSearchOverBoundWarning(scan) : undefined;
    const allWarnings = [...warnings, ...(truncated ? [truncated] : [])];
    return {
      outcome: "knowledge",
      ...(project ? { project } : {}),
      projects,
      items: page.items.map(toItem),
      completeness: page.completeness,
      ...total,
      ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
      ...(scan && scan.overBound > 0 ? { searchSkippedRecords: scan.overBound } : {}),
    };
  }

  /** The project a read is scoped to, through the policy gate; none for a read across the tracked projects. */
  private resolveScope(
    options: Pick<KnowledgeQuery, "projectRoot" | "projectId">,
  ): { project?: ProjectRecord; projectId?: string } | KnowledgeSkippedResult {
    let project: ProjectRecord | undefined;
    let projectId = options.projectId;
    let asked: PolicyDecision | undefined;
    if (options.projectRoot) {
      const decision = this.dependencies.checkProjectRoot(options.projectRoot);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      asked = decision;
      projectId = decision.project.id;
    }
    if (projectId) {
      const decision = this.dependencies.checkProjectById(projectId);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      project = decision.project;
      projectId = decision.project.id;
    }
    return {
      ...(project ? { project: asked ? projectAsAsked(project, asked) : project } : {}),
      ...(projectId ? { projectId } : {}),
    };
  }

  public count(options: KnowledgeQuery & { status: KnowledgeStatus }): KnowledgeCount {
    const { where, parameters, terms } = this.whereClause(options, options.projectId);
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

  /** How many Knowledge items of the status there are of each kind, from one pass of the index that lists them. */
  public countKinds(options: { projectId?: string; status?: KnowledgeStatus }): {
    kinds: Partial<Record<KnowledgeKind, number>>;
    totalAtLeast?: true;
  } {
    const source = knowledgeSource(options.projectId);
    const rows = this.db
      .prepare(
        `SELECT kind, COUNT(*) AS count FROM (
           SELECT k.kind AS kind FROM ${source.from} WHERE k.status = ? LIMIT ?) GROUP BY kind`,
      )
      .all(...source.parameters, options.status ?? "active", EXAMINED_ROW_LIMIT + 1) as Array<{
      kind: KnowledgeKind;
      count: number;
    }>;
    const examined = rows.reduce((sum, row) => sum + row.count, 0);
    return {
      kinds: Object.fromEntries(rows.map((row) => [row.kind, row.count])),
      ...(examined > EXAMINED_ROW_LIMIT ? { totalAtLeast: true as const } : {}),
    };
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
  private whereClause(options: KnowledgeQuery, projectId: string | undefined) {
    const { tests, ...rest } = this.listConditions(options, projectId);
    return {
      where: ["k.status = ?", ...tests.clauses].join(" AND "),
      parameters: [options.status ?? "active", ...tests.parameters],
      ...rest,
    };
  }

  /** The conditions beside the project and the status, which the index leads with: each is a test on a row examined. */
  private listConditions(
    options: KnowledgeQuery,
    projectId: string | undefined,
  ): {
    tests: { clauses: string[]; parameters: Array<string | number> };
    terms: string[];
    warnings: string[];
    unchecked: number;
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
    let unchecked = 0;
    // Staleness is compared in JavaScript, so its matches reach the statement as ids.
    if (options.possiblyStale) {
      const doubt = this.dependencies.inDoubt(projectId);
      unchecked = doubt.unchecked;
      clauses.push("k.id IN (SELECT value FROM json_each(?))");
      parameters.push(idListJson(doubt.items.map((item) => item.id)));
    }
    if (options.unreported) {
      clauses.push(`k.status = 'active' AND NOT EXISTS (SELECT 1
        FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "f")}
        WHERE f.knowledge_id = k.id AND ${LIVE_FEEDBACK_SQL("f")})`);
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
    return { tests: { clauses, parameters }, terms, warnings, unchecked };
  }
}
