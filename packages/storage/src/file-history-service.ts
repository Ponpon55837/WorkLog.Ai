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
  FileRenameHint,
  PolicyDecision,
  ScanCompleteness,
  SkippedResult,
} from "@work-intelligence/core";
import {
  COMPLETE,
  KEYSET_CURSOR_SHAPES,
  MAX_CHANGED_PATH_LENGTH,
  answerLabel,
  answerRecordId,
  combineCompleteness,
  pathKey,
  shownProject,
} from "@work-intelligence/core";
import { FILE_HISTORY_SESSION_LIMIT, repositoryPathSchema } from "@work-intelligence/schema";
import { truncateText } from "@work-intelligence/shared";
import { appliesToStrength } from "./applies-to-match.js";
import { AppliesToCandidates, type AppliesToCandidateRow } from "./query/applies-to-candidates.js";
import type { CursorValue } from "./query/cursor-codec.js";
import {
  clampLimit,
  keysetScope,
  readKeysetCursor,
  resumeCursor,
  type KeysetFilter,
  type KeysetScope,
  type KeysetSpec,
} from "./query/keyset.js";
import { skippedByRoot } from "./policy-helper.js";
import { byRowid, throughIndex } from "./database-schema.js";
import { PROJECT_NUMBER_SQL, byIdList, idListJson } from "./query/single-candidate.js";
import { rowVerificationSql } from "./query/session-index-sql.js";
import { joinMarks, readFields } from "./stored-fields.js";
import { pathCandidates, pathMatch, renameHint, type PathCandidate, type PathMatch } from "./file-history-paths.js";
import { unsettledIds, type ProjectionDefinition } from "./projector/projector.js";
import { SESSION_TEXT } from "./projector/session-text.js";
import { forkMarks } from "./knowledge-forks.js";
import { catchUpForRead, projectionReadState, type ProjectionReadState } from "./projector/read-gate.js";
import { CHANGED_PATHS, SESSION_PATHS, pathHash, type PathHash } from "./projector/session-paths.js";
import {
  FAILED,
  NEWEST_FIRST_SQL,
  NOT_RUN,
  NOT_SUPPLIED,
  STATUS_NAMES,
  pathRowBounds,
  pathsOfSession,
  rowsOfSpelling,
  spellingTag,
} from "./session-path-rows.js";
import { markedVerification, shownState, type StoredVerificationState } from "./session-verification.js";
import { storedSource } from "./session-source.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { normalizePath, type PathContext } from "./search-text.js";
import { CELLS } from "./stored-cells.js";
import { storedCaseSql } from "./stored-cell-sql.js";

export interface FileHistoryServiceDependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  /** A read-only store catches nothing up. */
  readOnly: boolean;
  /** The path projection and its hash; only a test passes others, to force collisions. */
  paths?: { projection: ProjectionDefinition; hash: PathHash };
}

/** One member row of a path's Sessions: the facts the path tables hold about it, and the Session's id while it exists. */
interface PathRow {
  session_id: string | null;
  /** Epoch milliseconds. */
  completed_at: number;
  session_walk_seq: number;
  status: number;
}

interface TotalsRow {
  status: number;
  sessions: number;
  broad: number;
  first: number;
  last: number;
  decisions: number | null;
  pending: number | null;
}

/** How many Sessions of a path hold what nobody can read, and how many of `summaries` `DECIDES_SQL` counted. */
interface UnreadableRow {
  summaries: number;
  decided: number;
  verification: number;
}

const NONE_UNREADABLE: UnreadableRow = { summaries: 0, decided: 0, verification: 0 };

/** The work summary of Session `s` holds a decision, as far as its text is JSON. */
const DECIDES_SQL = `CASE WHEN json_valid(s.work_summary_json)
  THEN json_array_length(s.work_summary_json, '$.decisions') > 0 ELSE 0 END`;
const SUMMARY_UNREADABLE_SQL = storedCaseSql("s.work_summary_json", CELLS.sessions.work_summary_json, {
  value: "0",
  absent: "0",
  unreadable: "1",
});

/** The statement parts that select one path's member rows, of one project, by key or by spelling. */
interface PathScope {
  where: string;
  parameters: readonly (string | number)[];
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
  completed_at: string;
  title: string;
  checkout: string | null;
  work_summary_json: string | null;
  verification: StoredVerificationState;
  /** The rename list is above `HINT_BYTES` and was not loaded. */
  changes_over: number;
  /** NULL when the list is above the bound or holds nothing ("[]"). */
  changes: string | null;
}

interface KnowledgeAppliesToRow extends AppliesToCandidateRow {
  id: string;
  title: string;
  updated_at: string;
}

interface TextLevel {
  title: number;
  decision: number;
  decisions: number;
  item: number;
  items: number;
  /** The longest rename hint, as JSON, given whole; a longer one is told as omitted. */
  hint: number;
}

interface PathHistory {
  path: string;
  resolved: string | undefined;
  /** The keyset filter of this path's Sessions: the cursor binds to the project, the mode and the matched path. */
  filter: KeysetFilter;
  totals: FileHistoryTotals;
  /** The spellings shown, the most used first, and whether there are more. */
  spellings: NonNullable<FileHistoryEntry["spellings"]>;
  moreSpellings: boolean;
  /** The rows read, whether or not the facts still hold them: the cursor follows the last one kept. */
  recent: PathRow[];
  attention: PathRow[];
  olderThanWindow: number;
  attentionCandidates: number;
}

/** The JSON text of the longest path without escapes: a wider one in `path` or `resolved` is cut and marked. */
const PATH_WIDTH = MAX_CHANGED_PATH_LENGTH + 2;
/** What `path` and `resolved` keep once nothing else of a file can go: the request names the path in full. */
const SHORTEST_PATH_WIDTH = 202;
const DEFAULT_SESSION_LIMIT = 5;
const ATTENTION_LIMIT = 3;
const ATTENTION_STATUSES = new Set([FAILED, NOT_RUN]);
const KNOWLEDGE_LIMIT = 5;
const KNOWLEDGE_TITLE_CHARS = 80;
const PENDING_TEXT_READ_CHARS = 200;
const FIRST_PATH_BUDGET = 4_000;
const EXTRA_PATH_BUDGET = 3_000;
const TEXT_LEVELS: readonly TextLevel[] = [
  { title: 100, decision: 120, decisions: 2, item: 80, items: 2, hint: Infinity },
  { title: 80, decision: 72, decisions: 1, item: 56, items: 1, hint: Infinity },
  { title: 56, decision: 0, decisions: 0, item: 0, items: 0, hint: 160 },
];
/** The most pending items any text level shows: a listed Session never needs more item rows than this. */
const PENDING_ITEMS_SHOWN = Math.max(...TEXT_LEVELS.map((level) => level.items));
const PATH_ROW_COLUMNS = `sp.id, sp.completed_at, sp.session_walk_seq, sp.status,
  (SELECT s.id FROM ${throughIndex("idx_sessions_walk_place", "s")} WHERE s.walk_seq = sp.session_walk_seq) AS session_id`;
/** A longer stored rename list is not read for a hint. */
const HINT_BYTES = 262_144;
const SPELLINGS_SHOWN = 5;
/** The characters of a path pattern. A file may be named with them, so they count only for a path with no record. */
const PATTERN_CHARS = /[*?]/;
/** A path written as a folder: "." itself, or ending in a separator, with or without a last ".". */
const WRITTEN_AS_FOLDER = /(^\.|[\\/]\.?)$/;

/** A path's Sessions, newest completion first: display order, completion time then `walk_seq` (see `KeysetClass`). */
const FILE_HISTORY_SESSIONS: KeysetSpec<PathRow> = {
  ...KEYSET_CURSOR_SHAPES.fileHistory,
  class: "display",
  columns: [
    {
      sql: "completed_at",
      direction: "desc",
      kind: "timestamp",
      read: (row) => new Date(row.completed_at).toISOString(),
    },
    { sql: "session_walk_seq", direction: "desc", kind: "integer", read: (row) => row.session_walk_seq },
  ],
  defaultLimit: DEFAULT_SESSION_LIMIT,
  maxLimit: FILE_HISTORY_SESSION_LIMIT,
};

/**
 * A list's completeness: the state of the path tables, with a cursor after the last row kept when older rows exist
 * (`from`: the position this page resumed). Behind with more to read says both.
 */
function pageCompleteness(
  state: Completeness,
  rows: readonly PathRow[],
  more: boolean,
  from: readonly CursorValue[] | undefined,
  filter: KeysetFilter,
  scope: KeysetScope,
): Completeness {
  const last = rows[rows.length - 1];
  const nextCursor =
    more && last !== undefined ? resumeCursor(FILE_HISTORY_SESSIONS, last, from, { filter }, scope) : undefined;
  if (nextCursor === undefined) return state;
  if (state.state === "pending") return { ...state, nextCursor };
  return { state: "partial", reason: "page_limit", nextCursor };
}

/** The path as written and, when the answer is about another one, that path. */
function pathFields(
  path: string,
  shown: string | undefined,
  width: number,
): Pick<FileHistoryEntry, "path" | "resolved"> {
  return {
    ...(answerLabel("path", path, width) as { path: string }),
    ...answerLabel("resolved", shown === path ? undefined : shown, width),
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
  const trimmed = (level: TextLevel): Result & { budgetTrimmed: true } => ({ ...render(level), budgetTrimmed: true });
  const [whole, ...shorter] = TEXT_LEVELS as [TextLevel, ...TextLevel[]];
  const first = render(whole);
  if (fits(first)) return first;
  let result = trimmed(whole);
  for (const level of shorter) {
    result = trimmed(level);
    if (fits(result)) return result;
  }
  while (!fits(result) && shrink()) result = trimmed(shorter[shorter.length - 1]!);
  return result;
}

export class FileHistoryService {
  private readonly projection: ProjectionDefinition;
  private readonly hash: PathHash;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: FileHistoryServiceDependencies,
  ) {
    this.projection = dependencies.paths?.projection ?? SESSION_PATHS;
    this.hash = dependencies.paths?.hash ?? pathHash;
  }

  public get(query: FileHistoryQuery): FileHistoryQueryResult | SkippedResult {
    const decision = this.dependencies.checkProjectRoot(query.projectRoot);
    if (!decision.allowed || !decision.project) {
      return skippedByRoot(decision);
    }
    const project = decision.project;
    // A path the request writes in full is written under the folder it names, which need not be the registered root (a
    // followed worktree, another name of the folder); the stored paths are relative to whichever folder made them.
    const contexts: PathContext[] = [
      ...(decision.canonicalRoot !== project.rootPath
        ? [{ name: project.name, rootPath: decision.canonicalRoot }]
        : []),
      { name: project.name, rootPath: project.rootPath },
    ];
    // One bounded try outside the transaction, so a read right after a write holds it; the state is judged inside.
    catchUpForRead(this.db, [{ projection: this.projection }], { readOnly: this.dependencies.readOnly });
    return runReadTransaction(this.db, () => this.read(query, project, contexts));
  }

  /** Everything read in one snapshot: the state of the path tables and, when they may be read, their rows. */
  private read(
    query: FileHistoryQuery,
    project: { id: string; name: string },
    contexts: PathContext[],
  ): FileHistoryQueryResult {
    const mode = query.match ?? "key";
    const limit = clampLimit(FILE_HISTORY_SESSIONS, query.limit);
    const scope: KeysetScope = keysetScope(this.db);
    const state = projectionReadState(this.db, [{ ...CHANGED_PATHS, projection: this.projection }], [project.id]);
    const wanted = query.paths.map((path) => ({ path, candidates: pathCandidates(path, mode, contexts) }));
    if (query.cursor !== undefined) {
      const [{ path, candidates }] = wanted as [(typeof wanted)[number]];
      return this.nextPage(project.id, mode, path, candidates, query.cursor, limit, state, scope);
    }
    // Knowledge scope is matched by the normalized keys of the request, which never read the path tables.
    const keys = [...new Set(query.paths.map((path) => normalizePath(path, contexts)).filter(Boolean))];
    const knowledge = this.applicableKnowledge(project.id, contexts, keys);
    const histories = state.readable
      ? this.pathHistories(project.id, mode, wanted, limit)
      : ([] as readonly PathHistory[]);
    const paths = histories.filter((history) => this.namesNoFile(project.id, history)).map(({ path }) => path);
    if (paths.length > 0) {
      const pending = state.completeness.state === "pending" ? { completeness: state.completeness } : {};
      return { outcome: "not_a_file", reason: "folder_or_pattern", paths, ...pending };
    }
    const shown = histories.flatMap((history) => [...history.recent, ...history.attention]);
    const texts = this.sessionTexts(project.id, shown);
    const pending = this.pendingItems(project.id, [...texts.keys()]);

    let pathWidth = PATH_WIDTH;
    const render = (level: TextLevel): FileHistoryResult => ({
      outcome: "file_history",
      project: shownProject({ id: project.id, name: project.name }),
      relation: "changed_files",
      files: histories.map((history) =>
        this.entry(history, pathWidth, level, texts, pending, state.completeness, scope),
      ),
      knowledge: knowledge.items,
      ...(knowledge.omitted > 0 ? { knowledgeOmitted: knowledge.omitted } : {}),
      completeness: combineCompleteness(state.completeness, [knowledge.scan]),
      readWith: "work_get_session",
      readArguments: { view: "handoff" },
    });
    // Attention goes before recent Sessions, from the path that shows the most; each path keeps one recent Session.
    // Then spellings, the length of the path labels and Knowledge: with all of them gone, any answer fits.
    return fitToBudget(budgetFor(Math.max(histories.length, 1)), render, () => {
      const largest = [...histories].sort(
        (left, right) => right.attention.length + right.recent.length - (left.attention.length + left.recent.length),
      )[0];
      const spelled = histories.find((history) => history.spellings.length > 0);
      if (largest && largest.attention.length > 0) largest.attention.pop();
      else if (largest && largest.recent.length > 1) {
        const dropped = largest.recent.pop()!;
        largest.olderThanWindow += 1;
        if (ATTENTION_STATUSES.has(dropped.status)) largest.attentionCandidates += 1;
      } else if (spelled) {
        spelled.spellings.pop();
        spelled.moreSpellings = true;
      } else if (pathWidth > SHORTEST_PATH_WIDTH) pathWidth = SHORTEST_PATH_WIDTH;
      else if (knowledge.items.pop()) knowledge.omitted += 1;
      else return false;
      return true;
    });
  }

  /**
   * A cursor call: the next page of one path's Sessions alone, read from the position by keyset (no totals and no
   * attention, which belong to the first read). The path is the one the cursor was made for, so the rows of this
   * moment do not choose it again, and a cursor is judged before the state: a wrong one is not told to come back. It is
   * fitted to the one-path budget by the same text levels, then by dropping its oldest Sessions; the cursor then
   * follows the last row left.
   */
  private nextPage(
    projectId: string,
    mode: PathMatch,
    path: string,
    candidates: readonly PathCandidate[],
    cursor: string,
    limit: number,
    state: ProjectionReadState,
    scope: KeysetScope,
  ): FileHistoryPageResult | { outcome: "invalid_cursor"; reason: string } {
    let refusal = "other_query";
    for (const [index, candidate] of candidates.entries()) {
      const filter: KeysetFilter = { projectId, mode, path: candidate.match };
      const from = readKeysetCursor(FILE_HISTORY_SESSIONS, cursor, { filter }, scope);
      if ("outcome" in from) {
        if (index === 0) refusal = from.reason;
        continue;
      }
      let pathWidth = PATH_WIDTH;
      const answered = () => ({
        outcome: "file_history_page" as const,
        ...pathFields(path, candidate.shown, pathWidth),
      });
      if (!state.readable)
        return {
          ...answered(),
          items: [],
          completeness: { ...state.completeness, nextCursor: cursor } as Completeness,
        };
      const read = this.pathRows(this.pathScope(projectId, mode, candidate.match), from, limit + 1);
      const rows = read.slice(0, limit);
      let more = read.length > limit;
      const texts = this.sessionTexts(projectId, rows);
      const pending = this.pendingItems(projectId, [...texts.keys()]);
      const render = (level: TextLevel): FileHistoryPageResult => ({
        ...answered(),
        items: this.digests(rows, level, texts, pending, filter, scope),
        completeness: pageCompleteness(state.completeness, rows, more, from, filter, scope),
      });
      return fitToBudget(budgetFor(1), render, () => {
        if (rows.length > 1) {
          rows.pop();
          more = true;
        } else if (pathWidth > SHORTEST_PATH_WIDTH) pathWidth = SHORTEST_PATH_WIDTH;
        else return false;
        return true;
      });
    }
    return { outcome: "invalid_cursor", reason: refusal };
  }

  /** The first read of each requested path, in the order asked; two inputs that end at one path are answered once. */
  private pathHistories(
    projectId: string,
    mode: PathMatch,
    wanted: ReadonlyArray<{ path: string; candidates: readonly PathCandidate[] }>,
    limit: number,
  ): PathHistory[] {
    const histories = new Map<string, PathHistory>();
    for (const { path, candidates } of wanted) {
      const chosen = this.chosenCandidate(projectId, mode, candidates);
      const match = chosen?.match ?? "";
      if (!histories.has(match)) histories.set(match, this.pathHistory(projectId, mode, path, chosen, limit));
    }
    return [...histories.values()];
  }

  /**
   * No record of the path as asked, and it is a pattern, or a folder: written as one, or holding a counted file (one
   * seek of the primary key of `path_stats`). Answering it "0 Sessions" would read as a file nobody changed.
   */
  private namesNoFile(projectId: string, { path, filter, totals }: PathHistory): boolean {
    if (totals.sessions > 0) return false;
    const match = filter.path as string;
    if (!match || PATTERN_CHARS.test(path) || WRITTEN_AS_FOLDER.test(path)) return true;
    const folder = pathKey(match);
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM ${byRowid("path_stats", "p")} WHERE p.project = ${PROJECT_NUMBER_SQL} AND p.path_key >= ? AND p.path_key < ? LIMIT 1`,
        )
        // "0" is the character after "/".
        .get(projectId, `${folder}/`, `${folder}0`),
    );
  }

  /** The first candidate the path tables hold a row of, else the first: one seek each. */
  private chosenCandidate(
    projectId: string,
    mode: PathMatch,
    candidates: readonly PathCandidate[],
  ): PathCandidate | undefined {
    const found = candidates.find((candidate) => {
      const scope = this.pathScope(projectId, mode, candidate.match);
      return this.db
        .prepare(`SELECT 1 FROM ${throughIndex("idx_session_paths_key", "sp")} WHERE ${scope.where} LIMIT 1`)
        .get(...scope.parameters);
    });
    return found ?? candidates[0];
  }

  /**
   * A path's member rows: by key, the one row per Session that names its first spelling; by spelling, that spelling's
   * rows. The hash seeks and the text decides, so a collision only costs a row read.
   */
  private pathScope(projectId: string, mode: PathMatch, match: string): PathScope {
    const path = `sp.key_hash = ? AND sp.project = ${PROJECT_NUMBER_SQL}`;
    if (mode !== "exact") {
      return {
        where: `${path} AND sp.key_head = 1 AND sp.path_key = ?`,
        parameters: [this.hash(projectId, match), projectId, match],
      };
    }
    return {
      where: `${path} AND ${rowsOfSpelling("?", "?")}`,
      parameters: [this.hash(projectId, pathKey(match)), projectId, spellingTag(this.hash, projectId, match), match],
    };
  }

  /**
   * Member rows newest first after `after` (a decoded cursor), at most `limit`. `counted` stands before the time in the
   * index, so its two values are two ranges in order, merged as they are read: O(limit), and by spelling also the rows
   * of the key's other spellings passed on the way.
   */
  private pathRows(
    path: PathScope,
    after: readonly CursorValue[] | undefined,
    limit: number,
    condition = "",
  ): PathRow[] {
    const bounds = pathRowBounds(undefined, after && [Date.parse(after[0] as string), after[1] as number]);
    const rows = [1, 0].map(
      (counted) => `SELECT ${PATH_ROW_COLUMNS} FROM ${throughIndex("idx_session_paths_key", "sp")}
        WHERE ${path.where} AND sp.counted = ${counted} ${condition} ${bounds.sql}`,
    );
    const parameters = [...path.parameters, ...bounds.parameters];
    return this.db
      .prepare(`${rows.join(" UNION ALL ")} ${NEWEST_FIRST_SQL} LIMIT ?`)
      .all(...parameters, ...parameters, limit) as unknown as PathRow[];
  }

  private pathHistory(
    projectId: string,
    mode: PathMatch,
    path: string,
    chosen: PathCandidate | undefined,
    limit: number,
  ): PathHistory {
    const match = chosen?.match ?? "";
    const scope = this.pathScope(projectId, mode, match);
    const read = chosen ? this.pathRows(scope, undefined, limit + 1) : [];
    const totals = this.totalsOf(projectId, chosen ? scope : undefined);
    const recent = read.slice(0, limit);
    const attentionCandidates =
      (totals.verification.failed ?? 0) +
      (totals.verification.not_run ?? 0) -
      recent.filter((row) => ATTENTION_STATUSES.has(row.status)).length;
    const last = recent[recent.length - 1];
    // Only when the counts say there is one below the listed rows does the walk down the index for it run.
    const spellings = chosen ? this.spellingsOf(projectId, mode, match) : [];
    const attention =
      attentionCandidates > 0 && last
        ? this.pathRows(
            scope,
            [new Date(last.completed_at).toISOString(), last.session_walk_seq],
            ATTENTION_LIMIT,
            `AND sp.status IN (${FAILED}, ${NOT_RUN})`,
          )
        : [];
    return {
      path,
      resolved: chosen?.shown,
      filter: { projectId, mode, path: match },
      totals,
      spellings: spellings.slice(0, SPELLINGS_SHOWN),
      moreSpellings: spellings.length > SPELLINGS_SHOWN,
      recent,
      attention,
      olderThanWindow: totals.sessions - recent.length,
      attentionCandidates,
    };
  }

  /**
   * One aggregate over the path's member rows, grouped by verification status: O(n_path) index entries plus, per
   * Session, its own row and its pending items.
   */
  private totalsOf(projectId: string, path: PathScope | undefined): FileHistoryTotals {
    const groups = path
      ? (this.db
          .prepare(
            `SELECT sp.status, COUNT(*) AS sessions,
               SUM(sp.broad) AS broad,
               MIN(sp.completed_at) AS first, MAX(sp.completed_at) AS last,
               SUM(${DECIDES_SQL}) AS decisions,
               SUM((SELECT COUNT(*) FROM ${throughIndex("idx_outstanding_items_project_status", "i")}
                 WHERE i.project_id = ? AND i.status = 'pending' AND i.source_session_id = s.id)) AS pending
             FROM ${throughIndex("idx_session_paths_key", "sp")}
             LEFT JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = sp.session_walk_seq
             WHERE ${path.where} GROUP BY sp.status`,
          )
          .all(projectId, ...path.parameters) as unknown as TotalsRow[])
      : [];
    const sum = (value: (row: TotalsRow) => number | null): number =>
      groups.reduce((total, row) => total + (value(row) ?? 0), 0);
    const sessions = sum((row) => row.sessions);
    const unreadable = path && sessions > 0 ? this.unreadableOf(path, sessions) : NONE_UNREADABLE;
    const marked = Object.entries({
      workSummary: unreadable.summaries,
      verification: unreadable.verification,
    }).filter(([, count]) => count > 0);
    const instant = (milliseconds: number): string => new Date(milliseconds).toISOString();
    return {
      sessions,
      ...(groups.length > 0
        ? {
            firstAt: instant(Math.min(...groups.map((row) => row.first))),
            lastAt: instant(Math.max(...groups.map((row) => row.last))),
          }
        : {}),
      verification: Object.fromEntries(
        groups.flatMap((row) => {
          const readable = row.sessions - (row.status === NOT_SUPPLIED ? unreadable.verification : 0);
          return readable > 0 ? [[STATUS_NAMES[row.status]!, readable]] : [];
        }),
      ),
      withDecisions: sum((row) => row.decisions) - unreadable.decided,
      ...(marked.length > 0 ? { unreadableSessions: Object.fromEntries(marked) } : {}),
      pendingItems: sum((row) => row.pending),
      broadChanges: sum((row) => row.broad),
    };
  }

  /**
   * Of the `sessions` of the path, those nobody can read the work summary or the verification of, as both indexes pass
   * over each such Session: only those they passed over or are behind on are read, or the path's where these are fewer.
   */
  private unreadableOf(path: PathScope, sessions: number): UnreadableRow {
    const lists = [SESSION_TEXT, this.projection].map((projection) => unsettledIds(this.db, projection, "session"));
    const ids = lists.every((list) => list !== undefined) ? [...new Set(lists.flat())] : undefined;
    if (ids?.length === 0) return NONE_UNREADABLE;
    const byId = ids && ids.length < sessions ? idListJson(ids) : undefined;
    const from = byId
      ? `${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
         CROSS JOIN ${byRowid("session_paths", "sp")} ON ${pathsOfSession("s.walk_seq")}`
      : `${throughIndex("idx_session_paths_key", "sp")}
         CROSS JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = sp.session_walk_seq`;
    return this.db
      .prepare(
        `SELECT TOTAL(summary) AS summaries, TOTAL(summary AND decides) AS decided, TOTAL(verification) AS verification
         FROM (
           SELECT ${SUMMARY_UNREADABLE_SQL} AS summary, ${DECIDES_SQL} AS decides,
             sp.status = ${NOT_SUPPLIED} AND ${rowVerificationSql("s.verification_json")} = 'unreadable' AS verification
           FROM ${from} WHERE ${path.where} LIMIT -1
         )`,
      )
      .get(...(byId ? [byId] : []), ...path.parameters) as unknown as UnreadableRow;
  }

  /**
   * The spellings of the key, over every row of it (a Session's second spelling is no member row): one index range,
   * O(n_path log n_path). They are told when they and, in `exact`, the asked one are more than one; the sixth only
   * says there are more.
   */
  private spellingsOf(projectId: string, mode: PathMatch, match: string): NonNullable<FileHistoryEntry["spellings"]> {
    const key = mode === "exact" ? pathKey(match) : match;
    const rows = this.db
      .prepare(
        `SELECT path_exact AS path, COUNT(*) AS sessions FROM ${throughIndex("idx_session_paths_key", "sp")}
         WHERE sp.key_hash = ? AND sp.project = ${PROJECT_NUMBER_SQL} AND sp.path_key = ?
         GROUP BY path_exact ORDER BY COUNT(*) DESC, path_exact LIMIT ${SPELLINGS_SHOWN + 1}`,
      )
      .all(this.hash(projectId, key), projectId, key) as unknown as NonNullable<FileHistoryEntry["spellings"]>;
    const named = new Set([...rows.map((row) => row.path), ...(mode === "exact" ? [match] : [])]);
    return named.size > 1 ? rows : [];
  }

  private entry(
    history: PathHistory,
    pathWidth: number,
    level: TextLevel,
    texts: Map<string, SessionTextRow>,
    pending: Map<string, PendingItems>,
    state: Completeness,
    scope: KeysetScope,
  ): FileHistoryEntry {
    return {
      ...pathFields(history.path, history.resolved, pathWidth),
      totals: history.totals,
      ...(history.spellings.length > 0 ? { spellings: history.spellings } : {}),
      ...(history.moreSpellings ? { moreSpellings: true as const } : {}),
      recent: {
        items: this.digests(history.recent, level, texts, pending, history.filter, scope),
        completeness: pageCompleteness(
          state,
          history.recent,
          history.olderThanWindow > 0,
          undefined,
          history.filter,
          scope,
        ),
      },
      attention: this.digests(history.attention, level, texts, pending, history.filter, scope),
      omitted: {
        older: history.olderThanWindow,
        attention: history.attentionCandidates - history.attention.length,
      },
    };
  }

  /** The rows the facts still hold; a voided, deleted or moved Session behind the path tables is left out. */
  private digests(
    rows: readonly PathRow[],
    level: TextLevel,
    texts: Map<string, SessionTextRow>,
    pending: Map<string, PendingItems>,
    filter: KeysetFilter,
    scope: KeysetScope,
  ): FileHistorySessionDigest[] {
    return rows.flatMap((row) => {
      const text = texts.get(row.session_id ?? "");
      return text ? [this.digest(row, text, level, pending, filter, scope)] : [];
    });
  }

  private digest(
    row: PathRow,
    text: SessionTextRow,
    level: TextLevel,
    pending: Map<string, PendingItems>,
    filter: KeysetFilter,
    scope: KeysetScope,
  ): FileHistorySessionDigest {
    const title = text.title;
    const { values, marks } = readFields("sessions", text, ["workSummary"]);
    const decisions = (values.workSummary?.decisions ?? []).map((value) => value.trim()).filter(Boolean);
    const { items, count } = pending.get(text.id) ?? { items: [], count: 0 };
    const shownDecisions = decisions.slice(0, level.decisions);
    const shownItems = items.slice(0, level.items);
    const truncated =
      title.length > level.title ||
      shownDecisions.some((value) => value.length > level.decision) ||
      shownItems.some((item) => item.text.length > level.item);
    const renamedFrom = this.hintOf(row, text, level, filter, scope);
    return {
      ...answerRecordId("id", text.id),
      completedAt: text.completed_at,
      title: truncateText(title, level.title),
      ...markedVerification(STATUS_NAMES[row.status]!, text.verification === "partial"),
      checkout: storedSource(text.checkout),
      ...joinMarks<"workSummary" | "verification">(marks, shownState(text.verification).marks),
      ...(shownDecisions.length > 0
        ? { decisions: shownDecisions.map((value) => truncateText(value, level.decision)) }
        : {}),
      ...(decisions.length > shownDecisions.length
        ? { decisionsOmitted: decisions.length - shownDecisions.length }
        : {}),
      ...(shownItems.length > 0
        ? {
            pendingItems: shownItems.map((item) => ({
              ...answerRecordId("id", item.id),
              text: truncateText(item.text, level.item),
            })),
          }
        : {}),
      ...(count > shownItems.length ? { pendingItemsOmitted: count - shownItems.length } : {}),
      ...(renamedFrom ? { renamedFrom } : {}),
      ...(truncated ? { truncated: true as const } : {}),
    };
  }

  private hintOf(
    row: PathRow,
    text: SessionTextRow,
    level: TextLevel,
    filter: KeysetFilter,
    scope: KeysetScope,
  ): FileRenameHint | undefined {
    if (text.changes_over) return { omitted: true };
    if (text.changes === null) return undefined;
    const mode = filter.mode as PathMatch;
    const hint = renameHint(text.changes, mode, filter.path as string);
    if (!hint) return undefined;
    // Its paths are given to be asked for next, so one that the read refuses (Git's own list may hold one) is not.
    const given = hint.previousPaths.every((path) => repositoryPathSchema.safeParse(path).success);
    if (!given || JSON.stringify(hint).length > level.hint) return { omitted: true };
    if (hint.uncertain) return hint;
    // The renaming Session's place in the old path's own list: what follows it was recorded before the name moved.
    const query = { filter: { ...filter, path: pathMatch(hint.previousPaths[0]!, mode) } };
    return { ...hint, cursor: resumeCursor(FILE_HISTORY_SESSIONS, row, undefined, query, scope) };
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

  /** The rows' Sessions that the facts hold live in this project: what a list may show, and their text. */
  private sessionTexts(projectId: string, rows: readonly PathRow[]): Map<string, SessionTextRow> {
    if (rows.length === 0) return new Map();
    const texts = this.db
      .prepare(
        `SELECT s.id, s.completed_at, s.title, s.checkout, s.work_summary_json,
           ${rowVerificationSql("s.verification_json")} AS verification,
           octet_length(s.changed_file_changes_json) > ${HINT_BYTES} AS changes_over,
           CASE WHEN octet_length(s.changed_file_changes_json) BETWEEN 3 AND ${HINT_BYTES}
             THEN s.changed_file_changes_json END AS changes
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
         WHERE s.project_id = ? AND s.voided_at IS NULL`,
      )
      .all(idListJson(rows.flatMap((row) => row.session_id ?? [])), projectId) as unknown as SessionTextRow[];
    return new Map(texts.map((row) => [row.id, row]));
  }

  private applicableKnowledge(
    projectId: string,
    contexts: PathContext[],
    keys: string[],
  ): { items: FileHistoryResult["knowledge"]; omitted: number; scan: ScanCompleteness } {
    if (keys.length === 0) return { items: [], omitted: 0, scan: COMPLETE };
    const candidates = new AppliesToCandidates(this.db, projectId, contexts, keys, ["active"]);
    const { budget } = candidates;
    const matched: Array<{ row: KnowledgeAppliesToRow; strength: number }> = [];
    for (const row of candidates.rows<KnowledgeAppliesToRow>(
      "k.id, k.title, k.updated_at",
      "k.project_id = ? AND k.status = 'active'",
      [projectId],
    )) {
      let strength = 0;
      for (const { pattern } of candidates.entries(row, contexts)) {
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
    const shown = matched.slice(0, KNOWLEDGE_LIMIT);
    const forks = forkMarks(
      this.db,
      shown.map(({ row }) => row.id),
    );
    return {
      items: shown.map(({ row }) => ({
        type: "knowledge" as const,
        ...answerRecordId("id", row.id),
        title: truncateText(row.title, KNOWLEDGE_TITLE_CHARS),
        ...(forks.has(row.id) ? { forked: true as const } : {}),
      })),
      omitted: Math.max(matched.length - KNOWLEDGE_LIMIT, 0),
      scan: candidates.completeness(),
    };
  }
}
