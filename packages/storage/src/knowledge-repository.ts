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
  PendingCompleteness,
  PolicyDecision,
  ProjectRecord,
} from "@work-intelligence/core";
import {
  LIST_SEARCH_CHARGE_FUNCTION,
  KNOWLEDGE_SEARCH_ROW_BYTES,
  runListSearchScan,
  widestOverBoundWarning,
} from "./list-search-scan.js";
import { searchedPageFields, type SearchCount } from "./list-search-page.js";
import type { SearchedText } from "./session-text-predicate.js";
import { createPageInfo } from "./pagination.js";
import { holdsWordSql } from "./search-fold.js";
import { listHoldsWordSql, listWordParameters } from "./stored-list-word.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { prepared } from "./prepared-statements.js";
import { knowledgeColumns } from "./session-record-codecs.js";
import { throughIndex } from "./database-schema.js";
import { staleFlags } from "./stale-flags.js";
import { forkMarksOf } from "./knowledge-forks.js";
import { byIdList, idListJson, givenTrackedProject, perTrackedProjectRow } from "./query/single-candidate.js";
import { keysetFilterOf, runKeysetMerged, type KeysetBudget } from "./query/keyset.js";
import { KNOWLEDGE_BY_UPDATED, type KnowledgeKeyRow } from "./query/keyset-specs.js";
import { projectAsAsked, refusal } from "./policy-helper.js";
import { LIVE_FEEDBACK_SQL } from "./query/validity.js";
import {
  KNOWLEDGE_DOUBT_SQL,
  knowledgeDoubtOf,
  type KnowledgeAnswerRow,
  type KnowledgeDoubtRow,
} from "./knowledge-feedback.js";

/** The window of a text search's per-record size cap, which a page by cursor names when it skipped a record. */
const KNOWLEDGE_SEARCH_CAP = {
  window: "knowledge.searchRowBytes",
  // The ranked recall reads its own index, which holds these records whole.
  next: " Search the same words with work_recall, which reads active ones.",
} as const;

/** A filter as SQL on the Knowledge row (`whereClause`). */
interface KnowledgeCondition {
  where: string;
  parameters: Array<string | number>;
  terms: string[];
  warnings: string[];
  /** Why the filter by `possiblyStale` may leave some out; empty when it leaves none out. */
  pending: readonly PendingCompleteness[];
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

type CompactKnowledgeRow = KnowledgeDoubtRow & {
  id: string;
  project_id: string;
  project_name: string | null;
  kind: KnowledgeKind;
  status: KnowledgeStatus;
  title: string;
  updated_at: string;
  applies_to_count: number;
  supersedes_id: string | null;
};

/** A row of the Agent's list: its columns and its key. */
type ListedRow<Row> = Row & KnowledgeKeyRow;

type KnowledgeCursorQueryResult<Item> =
  KnowledgeCursorResult<Item> | KnowledgeSkippedResult | { outcome: "invalid_cursor"; reason: string };

type KnowledgeMapper = (row: KnowledgeRepositoryRow) => KnowledgeRecord;
type KnowledgePage<Row> = { rows: Row[]; pageInfo: PageInfo };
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
  inDoubt(projectId?: string): { answer: readonly string[]; pending?: PendingCompleteness };
}

const SEARCHED_TEXTS = ["title", "body"] as const;
/** Each a JSON array, searched by its values. */
const SEARCHED_LISTS = ["tags_json", "references_json", "applies_to_json"] as const;
const SEARCHED_COLUMNS = [...SEARCHED_TEXTS, ...SEARCHED_LISTS];
const HOLDS_WORD_SQL = [
  ...SEARCHED_TEXTS.map((column) => holdsWordSql(`k.${column}`)),
  ...SEARCHED_LISTS.map((column) => listHoldsWordSql(`k.${column}`)),
].join(" OR ");
/** The parameters of `HOLDS_WORD_SQL`, in its order. */
const wordParameters = (term: string): string[] => [
  ...SEARCHED_TEXTS.map(() => term),
  ...SEARCHED_LISTS.flatMap(() => listWordParameters(term)),
];
/** octet_length reads the record header, so the text is measured without being loaded. */
const SEARCHED_BYTES = SEARCHED_COLUMNS.map((column) => `COALESCE(octet_length(k.${column}), 0)`).join(" + ");

const RECORD_COLUMNS = `${knowledgeColumns("k")}, tracked_project.name AS project_name`;
const COMPACT_COLUMNS = `k.id, k.project_id, tracked_project.name AS project_name, k.kind, k.status, k.title, k.updated_at, k.supersedes_id,
  CASE WHEN json_valid(k.applies_to_json) THEN json_array_length(k.applies_to_json) ELSE 0 END AS applies_to_count,
  ${KNOWLEDGE_DOUBT_SQL("k")}`;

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
    ...staleFlags(knowledgeDoubtOf(row)),
  };
}

/** The answer's budget as the page is cut by it: the capacity its frame leaves, and each row weighed as its item. */
function keysetBudgetOf<Row, Item>(
  budget: KnowledgeCursorQuery<Item>["budget"],
  frame: { project?: ProjectRecord; projects: ProjectRecord[]; warnings: string[]; searches: boolean },
  toItem: (row: Row) => Item,
): KeysetBudget<Row> | undefined {
  if (!budget) return undefined;
  const { project, projects, warnings, searches } = frame;
  const { exact } = budget;
  return {
    // F before the rows are read: a search may still add its skipped-records warning, so it is reserved.
    capacity:
      budget.capacity -
      budget.frame({
        ...(project ? { project } : {}),
        projects,
        warnings: [
          ...warnings,
          ...(searches ? [widestOverBoundWarning(KNOWLEDGE_SEARCH_ROW_BYTES, KNOWLEDGE_SEARCH_CAP.next)] : []),
        ],
        windows: searches ? [KNOWLEDGE_SEARCH_CAP.window] : [],
      }),
    weigh: (row) => budget.weigh(toItem(row)),
    ...(exact ? { exact: (rows: readonly Row[]) => exact(rows.map(toItem)) } : {}),
  };
}

export class KnowledgeRepository {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly mapKnowledge: KnowledgeMapper,
    private readonly buildPageInfo: PageInfoBuilder = createPageInfo,
    private readonly dependencies: KnowledgeRepositoryDependencies,
  ) {}

  /** The App's list: its total counts every record that matches, so a search reads each one whatever its size. */
  public search(options: KnowledgeQuery = {}): KnowledgeQueryResult | KnowledgeSkippedResult {
    return this.searchRows(options, RECORD_COLUMNS, this.mapKnowledge);
  }

  public searchCompact(
    options: KnowledgeQuery = {},
  ): KnowledgeQueryResult<CompactKnowledgeItem> | KnowledgeSkippedResult {
    const { map, marked } = this.compactItems();
    const result = this.searchRows(options, COMPACT_COLUMNS, map);
    return result.outcome === "knowledge" ? { ...result, items: marked(result.items) } : result;
  }

  private searchRows<Row, Item>(
    options: KnowledgeQuery,
    columns: string,
    map: (row: Row) => Item,
  ): KnowledgeQueryResult<Item> | KnowledgeSkippedResult {
    const scope = this.resolveScope(options);
    if ("outcome" in scope) return scope;
    const { project, projectId } = scope;
    const {
      where,
      parameters,
      terms,
      warnings,
      pending: [pending],
    } = this.whereClause(options, projectId, "every");
    const pageSize = options.pageSize ?? options.limit ?? 50;
    const projects = project ? [project] : this.dependencies.listTrackedProjects();
    const page =
      terms.length > 0
        ? this.searchTextPage<Row>(columns, where, parameters, options.page, pageSize, projectId)
        : this.searchPage<Row>(columns, where, parameters, options.page, pageSize, projectId);
    return {
      outcome: "knowledge",
      project,
      projects,
      items: page.rows.map(map),
      pageInfo: page.pageInfo,
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(pending ? { completeness: pending } : {}),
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
    const { map, marked } = this.compactItems();
    const { budget } = options;
    const exact = (items: readonly CompactKnowledgeItem[]) =>
      budget!.exact ? budget!.exact(marked(items)) : marked(items).map(budget!.weigh);
    return runReadTransaction(this.db, () => {
      const result = this.cursorRows(
        { ...options, ...(budget ? { budget: { ...budget, exact } } : {}) },
        `${COMPACT_COLUMNS}, k.walk_seq`,
        map,
      );
      return result.outcome === "knowledge" ? { ...result, items: marked(result.items) } : result;
    });
  }

  /** The compact items of one read, and their fork marks: one read for the items of a page, none asked for twice. */
  private compactItems() {
    const unmarked = new Map<string, CompactKnowledgeRow>();
    const forked = new Set<string>();
    return {
      map: (row: CompactKnowledgeRow): CompactKnowledgeItem => {
        if (row.supersedes_id !== null) unmarked.set(row.id, row);
        return toCompactKnowledgeItem(row);
      },
      marked: (items: readonly CompactKnowledgeItem[]): CompactKnowledgeItem[] => {
        const asked = items.flatMap(({ id, status }) => {
          const row = unmarked.get(id);
          unmarked.delete(id);
          return row ? [{ id, status, supersedesId: row.supersedes_id }] : [];
        });
        for (const id of forkMarksOf(this.db, asked).keys()) forked.add(id);
        return items.map((item) => (forked.has(item.id) ? { ...item, forked: true as const } : item));
      },
    };
  }

  private cursorRows<Row, Item>(
    options: KnowledgeCursorQuery<Item>,
    columns: string,
    map: (row: Row) => Item,
  ): KnowledgeCursorQueryResult<Item> {
    const scope = this.resolveScope(options);
    if ("outcome" in scope) return scope;
    const { project, projectId } = scope;
    const condition = this.whereClause(options, projectId);
    const { where, parameters, terms, warnings, pending } = condition;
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
    const budget = keysetBudgetOf(options.budget, { project, projects, warnings, searches: terms.length > 0 }, toItem);
    const read = () =>
      runKeysetMerged<ListedRow<Row>, string>(
        this.db,
        KNOWLEDGE_BY_UPDATED,
        { cursor: options.cursor, limit: options.limit, filter, ...(budget ? { budget } : {}) },
        projects.map((each) => each.id),
        (plan, partition) => {
          const source = knowledgeSource(partition);
          return {
            sql: `SELECT ${columns} FROM ${source.from}
                  WHERE ${where} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
            parameters: [...source.parameters, ...parameters, ...plan.whereParameters],
          };
        },
      );
    const { value: page, scan } =
      terms.length > 0
        ? runListSearchScan(this.db, 1, read, KNOWLEDGE_SEARCH_ROW_BYTES)
        : { value: read(), scan: undefined };
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    // Not known which Knowledge is in doubt, a filter by it has no exact total.
    const count = pending.length === 0 ? () => this.countMatching(condition, projectId) : undefined;
    const { cursor } = options;
    return {
      outcome: "knowledge",
      ...(project ? { project } : {}),
      projects,
      items: page.items.map(toItem),
      ...searchedPageFields({ cursor, page, scan, count, warnings, scans: pending }, KNOWLEDGE_SEARCH_CAP),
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

  public count(options: KnowledgeQuery & { status: KnowledgeStatus }): SearchCount {
    return this.countMatching(this.whereClause(options, options.projectId), options.projectId);
  }

  /**
   * The exact number of Knowledge records of a filter: O(the records of its status), with their text when it has words.
   */
  private countMatching({ where, parameters, terms }: KnowledgeCondition, projectId?: string): SearchCount {
    const source = knowledgeSource(projectId);
    const countWhere = () =>
      (
        prepared(
          this.db,
          `SELECT COUNT(*) AS count
             FROM ${source.from}
             WHERE ${where}`,
        ).get(...source.parameters, ...parameters) as { count: number }
      ).count;
    if (terms.length === 0) return { count: countWhere(), overBound: 0 };
    const { value, scan } = runListSearchScan(this.db, 1, countWhere, KNOWLEDGE_SEARCH_ROW_BYTES);
    return { count: value, overBound: scan.overBound };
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
      prepared(
        this.db,
        `SELECT COUNT(*) AS count
           FROM ${source.from}
           WHERE ${where}`,
      ).get(...source.parameters, ...parameters) as { count: number }
    ).count;
    const pageInfo = this.buildPageInfo(page, pageSize, total, 200);
    const rows = prepared(
      this.db,
      `SELECT ${columns}
         FROM ${source.from}
         WHERE ${where}
         ORDER BY k.updated_at DESC, k.walk_seq DESC
         LIMIT ? OFFSET ?`,
    ).all(...source.parameters, ...parameters, pageInfo.pageSize, (pageInfo.page - 1) * pageInfo.pageSize) as Row[];
    return { rows, pageInfo };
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
    const ids = (
      prepared(
        this.db,
        `SELECT k.id
           FROM ${source.from}
           WHERE ${where}
           ORDER BY k.updated_at DESC, k.walk_seq DESC`,
      ).all(...source.parameters, ...parameters) as Array<{ id: string }>
    ).map((row) => row.id);
    const pageInfo = this.buildPageInfo(page, pageSize, ids.length, 200);
    const pageIds = ids.slice((pageInfo.page - 1) * pageInfo.pageSize, pageInfo.page * pageInfo.pageSize);
    const rows =
      pageIds.length === 0
        ? []
        : (prepared(
            this.db,
            `SELECT ${columns}
               FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
               CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "tracked_project")}
                 ON tracked_project.id = k.project_id
               ORDER BY ids.key`,
          ).all(idListJson(pageIds)) as Row[]);
    return { rows, pageInfo };
  }

  /** The conditions on the Knowledge row; its project is the source's (`knowledgeSource`). */
  private whereClause(
    options: KnowledgeQuery,
    projectId: string | undefined,
    searched: SearchedText = "capped",
  ): KnowledgeCondition {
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
    let pending: PendingCompleteness[] = [];
    if (options.possiblyStale) {
      const doubt = this.dependencies.inDoubt(projectId);
      if (doubt.pending) pending = [doubt.pending];
      clauses.push("k.id IN (SELECT value FROM json_each(?))");
      parameters.push(idListJson(doubt.answer));
    }
    if (options.unreported) {
      clauses.push(`k.status = 'active' AND NOT EXISTS (SELECT 1
        FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "f")}
        WHERE f.knowledge_id = k.id AND ${LIVE_FEEDBACK_SQL("f")})`);
    }
    const { terms, warnings } = parseListSearchTerms(options.query?.trim() || options.q?.trim() || "");
    if (terms.length > 0) {
      // The charge sits in a CASE WHEN condition, which SQLite evaluates left to right and short-circuits; in a THEN
      // branch the OR was computed as a value and every column was searched.
      const charge = searched === "every" ? "" : `${LIST_SEARCH_CHARGE_FUNCTION}(${SEARCHED_BYTES}) AND`;
      const termClauses = terms.map(() => `CASE WHEN ${charge} (${HOLDS_WORD_SQL}) THEN 1 ELSE 0 END`);
      clauses.push(`(${termClauses.join(" AND ")})`);
      for (const term of terms) parameters.push(...wordParameters(term));
    }
    return { where: clauses.join(" AND ") || "1", parameters, terms, warnings, pending };
  }
}
