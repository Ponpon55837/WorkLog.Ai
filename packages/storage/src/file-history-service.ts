import type { DatabaseSync } from "node:sqlite";
import type {
  Completeness,
  FileHistoryEntry,
  FileHistoryPageResult,
  FileHistoryQuery,
  FileHistoryQueryResult,
  FileHistoryResult,
  FileHistorySessionDigest,
  FileHistoryTotals,
  PolicyDecision,
  ReportVerificationStatus,
  ScanCompleteness,
  SkippedResult,
} from "@work-intelligence/core";
import { COMPLETE, KEYSET_CURSOR_SHAPES, combineCompleteness } from "@work-intelligence/core";
import { FILE_HISTORY_SESSION_LIMIT } from "@work-intelligence/schema";
import { truncateText } from "@work-intelligence/shared";
import {
  appliesToColumnSql,
  appliesToEntries,
  appliesToStrength,
  createAppliesToBudget,
  hasAppliesToSql,
} from "./applies-to-match.js";
import { APPLIES_TO_FETCH_ROWS, AppliesToScanWindow } from "./query/applies-to-scan.js";
import type { CursorValue } from "./query/cursor-codec.js";
import {
  clampLimit,
  keysetScope,
  readKeysetCursor,
  resumeCursor,
  runKeyset,
  type KeysetFilter,
  type KeysetScope,
  type KeysetSpec,
} from "./query/keyset.js";
import { skippedByRoot } from "./policy-helper.js";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { parseWorkSummarySections } from "./session-record-codecs.js";
import { normalizePath, pathBasename, type PathContext } from "./search-text.js";

export interface FileHistoryServiceDependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  syncIndex(): void;
}

interface TouchRow {
  id: string;
  completed_at: string;
  walk_seq: number;
  status: ReportVerificationStatus;
  has_decisions: number;
  broad: number;
}

interface PendingRow {
  id: string;
  text: string;
}

/** A Session's first pending items as shown, and how many it has. */
interface PendingItems {
  items: PendingRow[];
  count: number;
}

interface SessionTextRow {
  id: string;
  title: string;
  work_summary_json: string | null;
}

interface KnowledgeAppliesToRow {
  id: string;
  title: string;
  /** NULL when the stored text is above MAX_STORED_APPLIES_TO_JSON_BYTES (not loaded). */
  applies_to_json: string | null;
  updated_at: string;
}

interface TextLevel {
  title: number;
  decision: number;
  decisions: number;
  item: number;
  items: number;
}

interface PathHistory {
  path: string;
  /** The keyset filter of this path's Sessions: the cursor binds to the project and the normalized path. */
  filter: KeysetFilter;
  totals: FileHistoryTotals;
  recent: TouchRow[];
  attention: TouchRow[];
  olderThanWindow: number;
  attentionCandidates: number;
}

const DEFAULT_SESSION_LIMIT = 5;
const ATTENTION_LIMIT = 3;
const ATTENTION_STATUSES = new Set<ReportVerificationStatus>(["failed", "not_run"]);
const KNOWLEDGE_LIMIT = 5;
const KNOWLEDGE_TITLE_CHARS = 80;
const PENDING_TEXT_READ_CHARS = 200;
const FIRST_PATH_BUDGET = 4_000;
const EXTRA_PATH_BUDGET = 3_000;
const TEXT_LEVELS: readonly TextLevel[] = [
  { title: 100, decision: 120, decisions: 2, item: 80, items: 2 },
  { title: 80, decision: 72, decisions: 1, item: 56, items: 1 },
  { title: 56, decision: 0, decisions: 0, item: 0, items: 0 },
];
/** The most pending items any text level shows: a listed Session never needs more item rows than this. */
const PENDING_ITEMS_SHOWN = Math.max(...TEXT_LEVELS.map((level) => level.items));

/** A path's Sessions, newest completion first: display order, completion time then `walk_seq` (see `KeysetClass`). */
const FILE_HISTORY_SESSIONS: KeysetSpec<TouchRow> = {
  ...KEYSET_CURSOR_SHAPES.fileHistory,
  class: "display",
  columns: [
    { sql: "s.completed_at", direction: "desc", kind: "timestamp", read: (row) => row.completed_at },
    { sql: "s.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: DEFAULT_SESSION_LIMIT,
  maxLimit: FILE_HISTORY_SESSION_LIMIT,
};

/**
 * The Sessions that changed a path; `after` is a keyset condition on `s`, and `tail` the order and limit. The path's
 * entries are read through their basename index into a list first, then each Session by its key: driven by the
 * `search_paths` table itself, the Session seek gained a Bloom filter (a pass over all Sessions) whenever the
 * statistics made the path's entries look many (docs/architecture.md, "資料庫沒有規劃器統計").
 */
function touchSql(after: string, tail: string): string {
  return `WITH touched AS MATERIALIZED (
      SELECT sp.doc_id AS id, sp.project_id, MIN(sp.weight) < 1 AS broad
      FROM ${throughIndex("idx_search_paths_basename", "sp")}
      WHERE sp.basename = ? AND sp.path = ? AND sp.doc_type = 'session' AND sp.project_id = ?
      GROUP BY sp.doc_id
    )
    SELECT s.id, s.completed_at, s.walk_seq,
      COALESCE(json_extract(s.verification_json, '$.status'), 'not_supplied') AS status,
      CASE WHEN json_valid(s.work_summary_json)
        THEN COALESCE(json_array_length(s.work_summary_json, '$.decisions'), 0) > 0 ELSE 0 END AS has_decisions,
      t.broad
    FROM touched t CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = t.id
    WHERE s.project_id = t.project_id AND s.voided_at IS NULL ${after}
    ${tail}`;
}

/** The page's completeness: a cursor after its last Session when older ones exist (`from`: the position it resumed). */
function pageCompleteness(
  items: readonly TouchRow[],
  more: boolean,
  from: readonly CursorValue[] | undefined,
  filter: KeysetFilter,
  scope: KeysetScope,
): Completeness {
  const last = items[items.length - 1];
  if (!more || last === undefined) return COMPLETE;
  return {
    state: "partial",
    reason: "page_limit",
    nextCursor: resumeCursor(FILE_HISTORY_SESSIONS, last, from, { filter }, scope),
  };
}

function totalsOf(rows: readonly TouchRow[], pendingItems: number): FileHistoryTotals {
  const verification: Partial<Record<ReportVerificationStatus, number>> = {};
  let withDecisions = 0;
  let broadChanges = 0;
  for (const row of rows) {
    verification[row.status] = (verification[row.status] ?? 0) + 1;
    withDecisions += row.has_decisions ? 1 : 0;
    broadChanges += row.broad ? 1 : 0;
  }
  return {
    sessions: rows.length,
    ...(rows.length > 0 ? { firstAt: rows[rows.length - 1]!.completed_at, lastAt: rows[0]!.completed_at } : {}),
    verification,
    withDecisions,
    pendingItems,
    broadChanges,
  };
}

function budgetFor(pathCount: number): number {
  return FIRST_PATH_BUDGET + EXTRA_PATH_BUDGET * Math.max(pathCount - 1, 0);
}

/**
 * The one fit of a file history response (first read and cursor page alike): render at each text level until the
 * result fits `budget`, then at the shortest level let `shrink` drop one Session at a time until it fits or `shrink`
 * has nothing left to drop. A result that needed either step carries `budgetTrimmed`.
 */
function fitToBudget<Result extends object>(
  budget: number,
  render: (level: TextLevel) => Result,
  shrink: () => boolean,
): Result & { budgetTrimmed?: true } {
  const fits = (result: Result): boolean => JSON.stringify(result).length <= budget;
  for (const [index, level] of TEXT_LEVELS.entries()) {
    const result = render(level);
    if (fits(result)) return index === 0 ? result : { ...result, budgetTrimmed: true };
  }
  const level = TEXT_LEVELS[TEXT_LEVELS.length - 1]!;
  let result = render(level);
  while (!fits(result) && shrink()) result = render(level);
  return { ...result, budgetTrimmed: true };
}

export class FileHistoryService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: FileHistoryServiceDependencies,
  ) {}

  public get(query: FileHistoryQuery): FileHistoryQueryResult | SkippedResult {
    const decision = this.dependencies.checkProjectRoot(query.projectRoot);
    if (!decision.allowed || !decision.project) {
      return skippedByRoot(decision);
    }
    const project = decision.project;
    // A path the request writes in full is written under the folder it names, which a followed worktree is not the
    // registered root of; the stored paths are relative to whichever folder made them.
    const contexts: PathContext[] = [
      ...(decision.member ? [{ name: project.name, rootPath: decision.canonicalRoot }] : []),
      { name: project.name, rootPath: project.rootPath },
    ];
    this.dependencies.syncIndex();

    const requested = new Map<string, string>();
    for (const path of query.paths) {
      const key = normalizePath(path, contexts);
      if (!requested.has(key)) requested.set(key, path.trim());
    }
    const scope: KeysetScope = keysetScope(this.db);
    const limit = clampLimit(FILE_HISTORY_SESSIONS, query.limit);
    if (query.cursor !== undefined) {
      const [key, path] = [...requested][0]!;
      return this.nextPage(project.id, key, path, query.cursor, limit, scope);
    }
    const histories = [...requested].map(([key, path]) => this.pathHistory(project.id, key, path, limit));
    const knowledge = this.applicableKnowledge(project.id, contexts, [...requested.keys()].filter(Boolean));
    const shown = histories.flatMap((history) => [...history.recent, ...history.attention]);
    const texts = this.sessionTexts(shown);
    const pending = this.pendingItems(
      project.id,
      shown.map((row) => row.id),
    );

    const render = (level: TextLevel): FileHistoryResult => ({
      outcome: "file_history",
      project: { id: project.id, name: project.name },
      relation: "changed_files",
      files: histories.map((history) => this.entry(history, level, texts, pending, scope)),
      knowledge: knowledge.items,
      ...(knowledge.omitted > 0 ? { knowledgeOmitted: knowledge.omitted } : {}),
      completeness: combineCompleteness(COMPLETE, [knowledge.scan]),
      readWith: "work_get_session",
      readArguments: { view: "handoff" },
    });
    // Attention goes before recent Sessions, from the path that shows the most; each path keeps one recent Session.
    return fitToBudget(budgetFor(histories.length), render, () => {
      const largest = [...histories].sort(
        (left, right) => right.attention.length + right.recent.length - (left.attention.length + left.recent.length),
      )[0]!;
      if (largest.attention.length > 0) largest.attention.pop();
      else if (largest.recent.length > 1) {
        largest.recent.pop();
        largest.olderThanWindow += 1;
      } else return false;
      return true;
    });
  }

  /**
   * A cursor call: the next page of one path's Sessions alone, read from the position by keyset (no totals and no
   * attention, which belong to the first read). It is fitted to the one-path budget by the same text levels, then by
   * dropping its oldest Sessions; the cursor then follows the last Session left.
   */
  private nextPage(
    projectId: string,
    key: string,
    path: string,
    cursor: string,
    limit: number,
    scope: KeysetScope,
  ): FileHistoryPageResult | { outcome: "invalid_cursor"; reason: string } {
    const filter: KeysetFilter = { projectId, path: key };
    const page = runKeyset(
      this.db,
      FILE_HISTORY_SESSIONS,
      { cursor, limit, filter },
      (plan) => ({
        sql: touchSql(plan.whereSql, `${plan.orderBySql} LIMIT ?`),
        parameters: [pathBasename(key), key, projectId, ...plan.whereParameters],
      }),
      scope,
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    // runKeyset accepted the cursor, so it reads as a position here.
    const from = readKeysetCursor(FILE_HISTORY_SESSIONS, cursor, { filter }, scope) as readonly CursorValue[];
    const items = [...page.items];
    let more = page.completeness.state === "partial";
    const texts = this.sessionTexts(items);
    const pending = this.pendingItems(
      projectId,
      items.map((row) => row.id),
    );
    const render = (level: TextLevel): FileHistoryPageResult => ({
      outcome: "file_history_page",
      path,
      items: items.map((row) => this.digest(row, level, texts, pending)),
      completeness: pageCompleteness(items, more, from, filter, scope),
    });
    return fitToBudget(budgetFor(1), render, () => {
      if (items.length <= 1) return false;
      items.pop();
      more = true;
      return true;
    });
  }

  private pathHistory(projectId: string, key: string, path: string, limit: number): PathHistory {
    const rows = key
      ? (this.db
          .prepare(touchSql("", "ORDER BY s.completed_at DESC, s.walk_seq DESC"))
          .all(pathBasename(key), key, projectId) as unknown as TouchRow[])
      : [];
    let pendingCount = 0;
    for (const count of this.pendingCounts(
      projectId,
      rows.map((row) => row.id),
    ).values())
      pendingCount += count;
    const recent = rows.slice(0, limit);
    const older = rows.slice(recent.length);
    const failures = older.filter((row) => ATTENTION_STATUSES.has(row.status));
    return {
      path,
      filter: { projectId, path: key },
      totals: totalsOf(rows, pendingCount),
      recent,
      attention: failures.slice(0, ATTENTION_LIMIT),
      olderThanWindow: older.length,
      attentionCandidates: failures.length,
    };
  }

  private entry(
    history: PathHistory,
    level: TextLevel,
    texts: Map<string, SessionTextRow>,
    pending: Map<string, PendingItems>,
    scope: KeysetScope,
  ): FileHistoryEntry {
    const digest = (row: TouchRow): FileHistorySessionDigest => this.digest(row, level, texts, pending);
    return {
      path: history.path,
      totals: history.totals,
      recent: {
        items: history.recent.map(digest),
        completeness: pageCompleteness(history.recent, history.olderThanWindow > 0, undefined, history.filter, scope),
      },
      attention: history.attention.map(digest),
      omitted: {
        older: history.olderThanWindow,
        attention: history.attentionCandidates - history.attention.length,
      },
    };
  }

  private digest(
    row: TouchRow,
    level: TextLevel,
    texts: Map<string, SessionTextRow>,
    pending: Map<string, PendingItems>,
  ): FileHistorySessionDigest {
    const text = texts.get(row.id);
    const title = text?.title ?? "";
    const decisions = (parseWorkSummarySections(text?.work_summary_json ?? null)?.decisions ?? [])
      .map((value) => value.trim())
      .filter(Boolean);
    const { items, count } = pending.get(row.id) ?? { items: [], count: 0 };
    const shownDecisions = decisions.slice(0, level.decisions);
    const shownItems = items.slice(0, level.items);
    const truncated =
      title.length > level.title ||
      shownDecisions.some((value) => value.length > level.decision) ||
      shownItems.some((item) => item.text.length > level.item);
    return {
      id: row.id,
      completedAt: row.completed_at,
      title: truncateText(title, level.title),
      verificationStatus: row.status,
      ...(shownDecisions.length > 0
        ? { decisions: shownDecisions.map((value) => truncateText(value, level.decision)) }
        : {}),
      ...(decisions.length > shownDecisions.length
        ? { decisionsOmitted: decisions.length - shownDecisions.length }
        : {}),
      ...(shownItems.length > 0
        ? { pendingItems: shownItems.map((item) => ({ id: item.id, text: truncateText(item.text, level.item) })) }
        : {}),
      ...(count > shownItems.length ? { pendingItemsOmitted: count - shownItems.length } : {}),
      ...(truncated ? { truncated: true as const } : {}),
    };
  }

  /**
   * Pending outstanding items of the listed Sessions as the digests show them: per Session with any, the first
   * `PENDING_ITEMS_SHOWN` by `(position, id)` (one bounded seek each), with its count from `pendingCounts`.
   */
  private pendingItems(projectId: string, sessionIds: readonly string[]): Map<string, PendingItems> {
    const first = this.db.prepare(
      `SELECT id, substr(text, 1, ?) AS text FROM outstanding_items
       WHERE project_id = ? AND status = 'pending' AND source_session_id = ?
       ORDER BY position, id LIMIT ?`,
    );
    const bySession = new Map<string, PendingItems>();
    for (const [id, count] of this.pendingCounts(projectId, sessionIds)) {
      const items = first.all(PENDING_TEXT_READ_CHARS, projectId, id, PENDING_ITEMS_SHOWN) as unknown as PendingRow[];
      bySession.set(id, { items, count });
    }
    return bySession;
  }

  /**
   * Pending outstanding items per Session, for the Sessions that have any: one seek of
   * `idx_outstanding_items_project_status` per listed Session plus the entries counted. Grouped by `ids.rowid`, which
   * `json_each` reports as its output order, so the groups stream in list order with no sort (one row returned per
   * Session). The digests' `pendingItemsOmitted` and a path's totals read it.
   */
  private pendingCounts(projectId: string, sessionIds: readonly string[]): Map<string, number> {
    if (sessionIds.length === 0) return new Map();
    const rows = this.db
      .prepare(
        `SELECT ids.value AS source_session_id, COUNT(*) AS count
         FROM ${byIdList("idx_outstanding_items_project_status", "i")}
           ON i.project_id = ? AND i.status = 'pending' AND i.source_session_id = ids.value
         GROUP BY ids.rowid`,
      )
      .all(idListJson(sessionIds), projectId) as Array<{ source_session_id: string; count: number }>;
    return new Map(rows.map((row) => [row.source_session_id, row.count]));
  }

  private sessionTexts(rows: readonly TouchRow[]): Map<string, SessionTextRow> {
    if (rows.length === 0) return new Map();
    const texts = this.db
      .prepare(
        `SELECT s.id, s.title, s.work_summary_json
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
      )
      .all(idListJson(rows.map((row) => row.id))) as unknown as SessionTextRow[];
    return new Map(texts.map((row) => [row.id, row]));
  }

  private applicableKnowledge(
    projectId: string,
    contexts: PathContext[],
    keys: string[],
  ): { items: FileHistoryResult["knowledge"]; omitted: number; scan: ScanCompleteness } {
    if (keys.length === 0) return { items: [], omitted: 0, scan: COMPLETE };
    const rows = this.db
      .prepare(
        `SELECT k.id, k.title, ${appliesToColumnSql("k.applies_to_json")} AS applies_to_json, k.updated_at
         FROM ${throughIndex("idx_knowledge_project_status_updated_walk", "k")}
         WHERE k.project_id = ? AND k.status = 'active' AND ${hasAppliesToSql("k.applies_to_json")}
         ORDER BY k.updated_at DESC, k.id ASC LIMIT ?`,
      )
      .iterate(projectId, APPLIES_TO_FETCH_ROWS) as Iterable<KnowledgeAppliesToRow>;
    const budget = createAppliesToBudget();
    const window = new AppliesToScanWindow(budget);
    const matched: Array<{ row: KnowledgeAppliesToRow; strength: number }> = [];
    for (const row of window.rows(rows)) {
      let strength = 0;
      for (const pattern of appliesToEntries(row.applies_to_json, contexts, budget)) {
        for (const key of keys) strength = Math.max(strength, appliesToStrength(pattern, key, budget));
      }
      if (budget.exhausted) break;
      if (strength > 0) matched.push({ row, strength });
    }
    matched.sort(
      (left, right) =>
        right.strength - left.strength ||
        right.row.updated_at.localeCompare(left.row.updated_at) ||
        left.row.id.localeCompare(right.row.id),
    );
    return {
      items: matched.slice(0, KNOWLEDGE_LIMIT).map(({ row }) => ({
        type: "knowledge" as const,
        id: row.id,
        title: truncateText(row.title, KNOWLEDGE_TITLE_CHARS),
      })),
      omitted: Math.max(matched.length - KNOWLEDGE_LIMIT, 0),
      scan: window.completeness(),
    };
  }
}
