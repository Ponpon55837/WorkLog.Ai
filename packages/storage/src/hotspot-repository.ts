import type { DatabaseSync } from "node:sqlite";
import {
  CHANGED_FILE_CHANGE_STATUSES,
  COMPLETE,
  combineCompleteness,
  foldForSearch,
  KEYSET_CURSOR_SHAPES,
  pathExact,
  pathKey,
  pathNeedle,
  type ChangedFileChangeStatus,
  type Completeness,
  type Hotspot,
  HotspotGroup,
  HotspotHint,
  HotspotSession,
  type CalendarRange,
  type SessionVerificationFilter,
  type Unreadable,
} from "@work-intelligence/core";
import { prepared, rebound } from "./prepared-statements.js";
import { rangeClauses } from "./query/calendar-range.js";
import type { CursorValue } from "./query/cursor-codec.js";
import {
  clampLimit,
  keysetScope,
  readKeysetCursor,
  resumeCursor,
  type KeysetQuery,
  type KeysetRefusal,
  type KeysetSpec,
} from "./query/keyset.js";
import {
  byIdList,
  idListJson,
  perTrackedProject,
  PROJECT_NUMBER_SQL,
  TRACKED_PROJECT_IDS_SQL,
} from "./query/single-candidate.js";
import { rowVerificationSql } from "./query/session-index-sql.js";
import { SESSION_VERIFICATION_SQL } from "./query/validity.js";
import { windowScan } from "./query/scan-window.js";
import { byRowid, throughIndex } from "./database-schema.js";
import type { ProjectionDefinition, ProjectionRead } from "./projector/projector.js";
import { holdsWordSql } from "./search-fold.js";
import { catchUpForRead, projectionReadState, type BesideRead } from "./projector/read-gate.js";
import { CHANGED_PATHS, pathHash, renameEnds, SESSION_PATHS } from "./projector/session-paths.js";
import {
  FAILED,
  IN_PROGRESS,
  NEWEST_FIRST_SQL,
  NOT_RUN,
  STATUS_NAMES,
  pathRowBounds,
  pathsOfSession,
} from "./session-path-rows.js";
import { compareSqlText } from "./sql-text-order.js";
import { normalizePath } from "./search-text.js";
import { shownState, type StoredVerificationState } from "./session-verification.js";
import { joinMarks, readFields } from "./stored-fields.js";

export interface HotspotOptions {
  projectId?: string;
  /** Completed within these days; without it, any time. */
  range?: CalendarRange;
  limit: number;
  groupBy: HotspotGroup;
  /** Leaves out the Sessions still in progress, as a report does; without it they count. */
  finishedOnly?: boolean;
  /** Only paths (or folders) that contain this text, in any case. */
  q?: string;
  /**
   * False for a reader of the counts and the Session IDs alone (a report's risks): no pass or partial count, no kind of
   * change, no total of the ranking or word of its cut, and each Session's status as the path index holds it, which
   * does not tell a pass with gaps from a pass.
   */
  outcomes?: false;
}

export interface HotspotAnswer {
  items: Hotspot[];
  total?: number;
  completeness: Completeness;
}

export interface HintAnswer {
  items: HotspotHint[];
  completeness: Completeness;
}

export interface HotspotSessionsOptions {
  projectId: string;
  /** The file as the request spells it. */
  path: string;
  /** Completed within these days; without it, any time. */
  range?: CalendarRange;
  cursor?: string;
  limit?: number;
}

export interface HotspotSessionsPage {
  items: HotspotSession[];
  completeness: Completeness;
}

interface CountRow {
  project_id: string;
  path_key: string;
  session_count: number;
  failed_count: number;
  not_run_count: number;
  last_changed_at: number;
  /** Read with `outcomes` only. */
  passed_count?: number;
  partial_count?: number;
  /** The paths of the whole ranking, on each of its rows. */
  total?: number;
}

/** The first `limit` paths, and how many the ranking has when the reader asked for `outcomes`. */
interface Ranking {
  paths: RankedPath[];
  total?: number;
}

/** A ranked path: its counts as the projection holds them, and the rows of its newest Sessions. */
interface RankedPath {
  projectId: string;
  key: string;
  sessionCount: number;
  failedCount: number;
  notRunCount: number;
  /** Counted from the Sessions of the range; `path_stats` holds neither, so all of time has none. */
  rangeCounts?: { passedCount: number; partialCount: number };
  lastChangedAt: number;
  preview: PreviewRow[];
}

interface PreviewRow {
  session_walk_seq: number;
  /** A file's; a folder is spelled from its newest listed Session. */
  path_exact?: string;
  /** As the path index holds it; a folder's rows have none. */
  status?: number;
}

/** A counted row of one file: a preview row with its place in the newest-first order. */
interface MemberRow extends PreviewRow {
  completed_at: number;
}

interface Fact {
  id: string;
  walk_seq: number;
  project_id: string;
  title: string;
  completed_at: string;
  /** Read with `outcomes` only, as the changes are. */
  verification?: StoredVerificationState;
  /** What the Session recorded of its files; only read for a file's rows. */
  changes: unknown[];
  marks: Unreadable<"changedFileChanges">;
}

/** The most paths one answer lists; a caller may ask for fewer. */
export const HOTSPOT_LIST_LIMIT = 100;
const RECENT_SESSIONS = 5;
/** A longer stored change list is not read: its files are listed without the kind of change. */
const CHANGES_BYTES = 65_536;

/** The condition of `finishedOnly` on a row of the path index: a status it could not read is none, so it counts. */
const finishedSql = (finishedOnly: boolean | undefined): string =>
  finishedOnly ? `AND sp.status <> ${IN_PROGRESS}` : "";

/**
 * The counted Sessions of one file, newest completion first, `walk_seq` within one instant (`session-path-rows.ts`):
 * the order of `idx_session_paths_key` read backwards, so a page is one seek from the cursor.
 */
const HOTSPOT_SESSIONS: KeysetSpec<MemberRow> = {
  ...KEYSET_CURSOR_SHAPES.hotspotSessions,
  class: "display",
  columns: [
    { sql: "sp.completed_at", direction: "desc", kind: "integer", read: (row) => row.completed_at },
    { sql: "sp.session_walk_seq", direction: "desc", kind: "integer", read: (row) => row.session_walk_seq },
  ],
  defaultLimit: 20,
  maxLimit: 100,
};
const RANK_SQL = "session_count DESC, failed_count DESC, last_changed_at DESC, path_key ASC, project_id ASC";
/**
 * The counts of the rows of `touched` per (project, path). A row's `status` is the Session's state with `outcomes`, else
 * the path index's number for it.
 */
function countsSql(outcomes: boolean): string {
  const count = (state: SessionVerificationFilter, indexed: number) =>
    `COUNT(*) FILTER (WHERE status = ${outcomes ? `'${state}'` : indexed})`;
  const passes = `COUNT(*) FILTER (WHERE status = 'passed') AS passed_count,
    COUNT(*) FILTER (WHERE status = 'partial') AS partial_count,`;
  return `SELECT project_id, path_key, COUNT(*) AS session_count, ${outcomes ? passes : ""}
    ${count("failed", FAILED)} AS failed_count, ${count("not_run", NOT_RUN)} AS not_run_count,
    MAX(completed_at) AS last_changed_at
  FROM touched GROUP BY project_id, path_key`;
}
/** The first paths of the groups `counted`, each with how many groups there are: kept once, for the count and the rank. */
const COUNTED_TOP_SQL = `SELECT *, (SELECT COUNT(*) FROM counted) AS total FROM counted ORDER BY ${RANK_SQL} LIMIT ?`;
const HINT_MIN_SESSIONS = 3;
const HINT_DAYS = 30;
const HINT_EXPLICIT_PATHS = 3;

// rtrim(key, <key without "/">) strips the file name; the second rtrim drops the trailing slash.
const DIRECTORY_KEY = `CASE WHEN instr(sp.path_key, '/') > 0
  THEN rtrim(rtrim(sp.path_key, replace(sp.path_key, '/', '')), '/') ELSE '.' END`;

/** The folder a stored spelling is in, "." for a file at the top. */
function directoryOf(path: string): string {
  const cut = path.lastIndexOf("/");
  if (cut < 0) return ".";
  return cut === 0 ? "/" : path.slice(0, cut);
}

function rankedPath(row: CountRow): RankedPath {
  return {
    projectId: row.project_id,
    key: row.path_key,
    sessionCount: row.session_count,
    failedCount: row.failed_count,
    notRunCount: row.not_run_count,
    ...(row.passed_count === undefined
      ? {}
      : { rangeCounts: { passedCount: row.passed_count, partialCount: row.partial_count! } }),
    lastChangedAt: row.last_changed_at,
    preview: [],
  };
}

/** The period's instants as the path index holds them: milliseconds, `[from, before)`. */
function instants(range: CalendarRange | undefined): { from?: number; before?: number } {
  return {
    ...(range?.start === undefined ? {} : { from: Date.parse(range.start) }),
    ...(range?.end === undefined ? {} : { before: Date.parse(range.end) }),
  };
}

/** The listed rows whose Session is still there, live and the project's. */
function stillListed<Row extends PreviewRow>(
  rows: readonly Row[],
  projectId: string,
  facts: ReadonlyMap<number, Fact>,
): Row[] {
  return rows.filter((row) => facts.get(row.session_walk_seq)?.project_id === projectId);
}

/** The kind of change recorded for a stored spelling: its own entry, one of another case, then a rename away from it. */
function changeOf(changes: readonly unknown[], path: string): ChangedFileChangeStatus | undefined {
  const key = pathKey(path);
  let sameKey: ChangedFileChangeStatus | undefined;
  let movedAway: ChangedFileChangeStatus | undefined;
  for (const item of changes) {
    const ends = renameEnds(item);
    if (!ends) continue;
    const status = CHANGED_FILE_CHANGE_STATUSES.find((known) => known === (item as { status?: unknown }).status);
    if (ends.to === path && status) return status;
    if (pathKey(ends.to) === key) sameKey ??= status;
    else if (ends.renamed && pathKey(ends.from!) === key) movedAway = "renamed";
  }
  return sameKey ?? movedAway;
}

function sessionOf(row: PreviewRow, facts: ReadonlyMap<number, Fact>): HotspotSession {
  const fact = facts.get(row.session_walk_seq)!;
  const change = row.path_exact === undefined ? undefined : changeOf(fact.changes, row.path_exact);
  const { verification, marks } = shownState(fact.verification ?? STATUS_NAMES[row.status!]!);
  return {
    id: fact.id,
    title: fact.title,
    completedAt: fact.completed_at,
    verificationStatus: verification,
    ...(change === undefined ? {} : { change }),
    ...joinMarks<"verification" | "changedFileChanges">(marks, fact.marks),
  };
}

export class HotspotRepository {
  private readonly changedPaths: ProjectionRead;

  public constructor(
    private readonly db: DatabaseSync,
    projection: ProjectionDefinition = SESSION_PATHS,
    private readonly hash = pathHash,
  ) {
    this.changedPaths = { ...CHANGED_PATHS, projection };
  }

  /** One bounded try to apply what the path index has not, before the transaction that reads it. */
  public catchUp(readOnly: boolean): void {
    catchUpForRead(this.db, [this.changedPaths], { readOnly });
  }

  /**
   * The paths changed by the most Sessions. In the caller's read transaction, the state first: while the path index is
   * unreadable none of its tables is read. Each previewed Session is checked against its own row, and left out when it
   * is gone, voided or another project's; the counts are the index's. Cost, R the `session_paths`
   * rows of the Sessions completed in the range:
   *   files, all time      (a stored count holds the Sessions in progress, so with `finishedOnly` as a range)
   *                        each project's first path and at most `limit` next ones in rank order, then per listed
   *                        path one seek of `RECENT_SESSIONS` rows; one index entry per path for a total above `limit`;
   *   files, a range       about 60 per R, then the same seek inside the range;
   *   folders, any range   about 120 per R (all of them without a range: a Session counts once per folder, which the
   *                        counts per file cannot give).
   * A range also reads the verification of each of its Sessions once, unless `outcomes` is false. `q` is checked on each
   * of the R rows before they are counted; over all time it reads every Session.
   * `known` names the projects the caller's snapshot has read.
   */
  public hotspots(options: HotspotOptions, known: ReadonlyMap<string, string> = new Map()): HotspotAnswer {
    const projects = options.projectId === undefined ? "tracked" : [options.projectId];
    const state = projectionReadState(this.db, [this.changedPaths], projects);
    if (!state.readable) return { items: [], completeness: state.completeness };
    const { range, groupBy, finishedOnly, outcomes = true } = options;
    const stored = range?.start === undefined && range?.end === undefined && options.q === undefined && !finishedOnly;
    let ranking: Ranking;
    if (groupBy === "directory") ranking = this.folders(options);
    else {
      ranking = stored ? this.allTimeFiles(options) : this.rangeFiles(options);
      this.addNewest(ranking.paths, range, finishedOnly);
    }
    const items = this.listed(ranking.paths, groupBy, known, outcomes);
    if (ranking.total === undefined) return { items, completeness: state.completeness };
    const cut = windowScan("insights.hotspots", ranking.total, options.limit);
    return { items, total: ranking.total, completeness: combineCompleteness(state.completeness, [cut]) };
  }

  /**
   * One page of the Sessions a file's hotspot counts (#637). In the caller's read transaction, the cursor first, then
   * the state: while the path index is unreadable none of its tables is read and the request's cursor is given back.
   * With `C` the counted Sessions of the file in the range, `c` the cursor and `n` the page size:
   *   page = the first n of { r in C : (completed_at, walk_seq) < c } in descending order
   * by one seek and n + 1 rows, whatever the size of C. The next cursor is the n-th row read, listed or not, so a row
   * the check against `sessions` leaves out still moves the walk on. The cursor is bound to the range's instants.
   */
  public sessions(options: HotspotSessionsOptions): HotspotSessionsPage | KeysetRefusal {
    const { projectId, range } = options;
    const exact = pathExact(options.path);
    const key = exact === undefined ? "" : pathKey(exact);
    const query: KeysetQuery = { filter: { projectId, path: key }, range: instants(range) };
    const scope = keysetScope(this.db);
    let after: readonly CursorValue[] | undefined;
    if (options.cursor !== undefined) {
      const values = readKeysetCursor(HOTSPOT_SESSIONS, options.cursor, query, scope);
      if ("outcome" in values) return values;
      after = values;
    }
    const state = projectionReadState(this.db, [this.changedPaths], [projectId]);
    if (!state.readable) {
      const kept = options.cursor === undefined ? {} : { nextCursor: options.cursor };
      return { items: [], completeness: { ...state.completeness, ...kept } as Completeness };
    }
    const limit = clampLimit(HOTSPOT_SESSIONS, options.limit);
    // A path no Session can have recorded has no rows.
    const rows =
      exact === undefined
        ? []
        : this.newestRows<MemberRow>(", sp.completed_at", range, after)(projectId, key, limit + 1);
    const page = rows.slice(0, limit);
    const paged: Completeness =
      rows.length <= limit
        ? COMPLETE
        : {
            state: "partial",
            reason: "page_limit",
            nextCursor: resumeCursor(HOTSPOT_SESSIONS, page.at(-1)!, after, query, scope),
          };
    const facts = this.facts(
      page.map((row) => row.session_walk_seq),
      "file",
      true,
    );
    return {
      items: stillListed(page, projectId, facts).map((row) => sessionOf(row, facts)),
      completeness: combineCompleteness(paged, state.completeness.state === "pending" ? [state.completeness] : []),
    };
  }

  /**
   * A k-way merge of each project's `idx_path_stats_rank` range through a heap, in one statement: the queue of the
   * recursion, read in rank order, starts with each project's first path, and each path taken puts in its project's
   * next. P first paths and at most `limit` next ones, whatever a project holds.
   */
  private allTimeFiles({ projectId, limit }: HotspotOptions): Ranking {
    const tracked = `${TRACKED_PROJECT_IDS_SQL}${projectId === undefined ? "" : " AND p.id = ?"}`;
    const ranked = throughIndex("idx_path_stats_rank", "n");
    const columns = "s.path_key, s.session_count, s.failed_count, s.not_run_count, s.last_changed_at, s.project";
    const rows = this.db
      .prepare(
        `WITH RECURSIVE merged (project_id, path_key, session_count, failed_count, not_run_count, last_changed_at, project) AS (
           SELECT p.id, ${columns} FROM (${tracked}) ids
             CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = ids.id
             CROSS JOIN ${byRowid("path_stats", "s")} ON s.project = p.walk_seq AND s.path_key = (
               SELECT n.path_key FROM ${ranked} WHERE n.project = p.walk_seq
               ORDER BY n.session_count DESC, n.failed_count DESC, n.last_changed_at DESC, n.path_key LIMIT 1)
           UNION ALL
           SELECT m.project_id, ${columns} FROM merged m CROSS JOIN ${byRowid("path_stats", "s")}
             ON s.project = m.project AND s.path_key = COALESCE(
               (SELECT n.path_key FROM ${ranked}
                WHERE n.project = m.project AND n.session_count = m.session_count
                  AND n.failed_count = m.failed_count AND n.last_changed_at = m.last_changed_at
                  AND n.path_key > m.path_key
                ORDER BY n.path_key LIMIT 1),
               (SELECT n.path_key FROM ${ranked}
                WHERE n.project = m.project AND (n.session_count, n.failed_count, n.last_changed_at)
                  < (m.session_count, m.failed_count, m.last_changed_at)
                ORDER BY n.session_count DESC, n.failed_count DESC, n.last_changed_at DESC, n.path_key LIMIT 1))
           ORDER BY 3 DESC, 4 DESC, 6 DESC, 2, 1
           LIMIT ?)
         SELECT project_id, path_key, session_count, failed_count, not_run_count, last_changed_at FROM merged`,
      )
      .all(...(projectId === undefined ? [] : [projectId]), limit) as unknown as CountRow[];
    const paths = rows.map(rankedPath);
    if (paths.length < limit) return { paths, total: paths.length };
    const { total } = this.db
      .prepare(
        `SELECT COUNT(*) AS total FROM (${tracked}) ids
           CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = ids.id
           CROSS JOIN ${throughIndex("idx_path_stats_rank", "s")} ON s.project = p.walk_seq`,
      )
      .get(...(projectId === undefined ? [] : [projectId])) as { total: number };
    return { paths, total };
  }

  /** The Sessions of the range drive, each through its own rows by their ids. */
  private rangeFiles(options: HotspotOptions): Ranking {
    const { outcomes = true } = options;
    const source = this.sessionRows(options, "sp.path_key");
    const counts = countsSql(outcomes);
    const top = outcomes
      ? `, counted AS MATERIALIZED (${counts}) ${COUNTED_TOP_SQL}`
      : ` ${counts} ORDER BY ${RANK_SQL} LIMIT ?`;
    const rows = this.db
      .prepare(`WITH touched AS NOT MATERIALIZED (${source.sql})${top}`)
      .all(...source.parameters, options.limit) as unknown as CountRow[];
    return { paths: rows.map(rankedPath), ...(outcomes ? { total: rows[0]?.total ?? 0 } : {}) };
  }

  /** As `rangeFiles`, a Session once per folder, and the newest Sessions of each listed folder from the same rows. */
  private folders(options: HotspotOptions): Ranking {
    const source = this.sessionRows(options, DIRECTORY_KEY);
    const rows = this.db
      .prepare(
        `WITH touched AS (${source.sql.replace("SELECT", "SELECT DISTINCT")}),
         counted AS MATERIALIZED (${countsSql(true)}),
         top AS (${COUNTED_TOP_SQL}),
         recent AS (
           SELECT t.project_id, t.path_key, t.session_walk_seq,
                  ROW_NUMBER() OVER (PARTITION BY t.project_id, t.path_key
                    ORDER BY t.completed_at DESC, t.session_walk_seq DESC) AS position
           FROM touched t WHERE (t.project_id, t.path_key) IN (SELECT project_id, path_key FROM top)
         ),
         latest AS (SELECT * FROM recent WHERE position <= ?)
         SELECT top.project_id, top.path_key, top.session_count, top.passed_count, top.partial_count,
                top.failed_count, top.not_run_count, top.last_changed_at, top.total, latest.session_walk_seq
         FROM latest CROSS JOIN top ON +top.path_key = latest.path_key AND +top.project_id = latest.project_id
         ORDER BY top.session_count DESC, top.failed_count DESC, top.last_changed_at DESC, top.path_key ASC,
                  top.project_id ASC, latest.position ASC`,
      )
      .all(...source.parameters, options.limit, RECENT_SESSIONS) as unknown as Array<
      CountRow & { session_walk_seq: number }
    >;
    const ranked: RankedPath[] = [];
    let current: RankedPath | undefined;
    for (const row of rows) {
      if (!current || current.projectId !== row.project_id || current.key !== row.path_key) {
        current = rankedPath(row);
        ranked.push(current);
      }
      current.preview.push({ session_walk_seq: row.session_walk_seq });
    }
    return { paths: ranked, total: rows[0]?.total ?? 0 };
  }

  /**
   * The counted rows of the live Sessions completed in the range, the Sessions driving (`perTrackedProject`; a
   * project's scope is a check on the listed project, so the other projects' Sessions are never sought), so the range
   * is part of each project's seek. `sp.path_key` or a folder of it is `key`; the project is the Session's own.
   * `status` is the path index's, or with `outcomes` the Session's state, worked out once per Session: `LIMIT -1` keeps
   * SQLite from moving it to each path.
   */
  private sessionRows(options: HotspotOptions, key: string): { sql: string; parameters: string[] } {
    const { projectId, outcomes = true } = options;
    const q = options.q === undefined ? undefined : foldForSearch(pathNeedle(options.q));
    const period = rangeClauses("s.completed_at", options.range);
    const given = projectId !== undefined;
    const state = outcomes ? `, ${SESSION_VERIFICATION_SQL("s")} AS status` : "";
    return {
      sql: `SELECT live.project_id, ${key} AS path_key, sp.completed_at, sp.session_walk_seq,
              ${outcomes ? "live" : "sp"}.status
            FROM (SELECT s.walk_seq, s.project_id${state}
                  FROM ${perTrackedProject("idx_sessions_project_voided_completed", "s", given)}
                  WHERE s.voided_at IS NULL ${period.clauses.map((clause) => `AND ${clause}`).join(" ")}
                  ${outcomes ? "LIMIT -1" : ""}) live
            CROSS JOIN ${byRowid("session_paths", "sp")} ON ${pathsOfSession("live.walk_seq")}
            WHERE sp.counted = 1 ${finishedSql(options.finishedOnly)}
              ${q === undefined ? "" : `AND ${holdsWordSql(key)}`}`,
      parameters: [...(given ? [projectId] : []), ...period.parameters, ...(q === undefined ? [] : [q])],
    };
  }

  /** The newest rows of each listed file inside the range. */
  private addNewest(
    ranked: readonly RankedPath[],
    range: CalendarRange | undefined,
    finishedOnly: boolean | undefined,
  ): void {
    const newest = this.newestRows<PreviewRow>("", range, undefined, finishedOnly);
    for (const path of ranked) path.preview = newest(path.projectId, path.key, RECENT_SESSIONS);
  }

  /**
   * The counted rows of one file inside the range and after `after`, newest first: one seek of the index,
   * and as many rows as asked for. `position` names the columns a caller reads beyond a preview's.
   */
  private newestRows<Row extends PreviewRow>(
    position: "" | ", sp.completed_at",
    range: CalendarRange | undefined,
    after: readonly CursorValue[] | undefined,
    finishedOnly?: boolean,
  ): (projectId: string, key: string, limit: number) => Row[] {
    const bounds = pathRowBounds(instants(range), after as [number, number] | undefined);
    const statement = this.db.prepare(
      `SELECT sp.session_walk_seq, sp.path_exact, sp.status${position}
       FROM ${throughIndex("idx_session_paths_key", "sp")}
       WHERE sp.key_hash = ${rebound()} AND sp.counted = 1 AND sp.project = ${PROJECT_NUMBER_SQL} AND sp.path_key = ${rebound()}
         ${finishedSql(finishedOnly)} ${bounds.sql}
       ${NEWEST_FIRST_SQL} LIMIT ${rebound()}`,
    );
    return (projectId, key, limit) =>
      statement.all(this.hash(projectId, key), projectId, key, ...bounds.parameters, limit) as unknown as Row[];
  }

  /** The row of each of the Sessions that is live, in one statement; a file's rows also need what was done to it. */
  private facts(walkSeqs: readonly number[], groupBy: HotspotGroup, outcomes: boolean): Map<number, Fact> {
    const json = "s.changed_file_changes_json";
    const changes =
      groupBy === "file" ? `CASE WHEN octet_length(${json}) <= ${CHANGES_BYTES} THEN ${json} END` : "NULL";
    const read = outcomes
      ? `, ${rowVerificationSql("s.verification_json")} AS verification, ${changes} AS changes_json`
      : "";
    const rows = this.db
      .prepare(
        `SELECT s.id, s.walk_seq, s.project_id, s.title, s.completed_at${read}
         FROM ${byIdList("ux_sessions_walk_seq", "s")} ON s.walk_seq = ids.value WHERE s.voided_at IS NULL`,
      )
      .all(idListJson(walkSeqs)) as unknown as Array<
      Omit<Fact, "changes" | "marks"> & { changes_json?: string | null }
    >;
    return new Map(
      rows.map(({ changes_json, ...fact }) => {
        const row = { changed_file_changes_json: changes_json };
        const { values, marks } = readFields("sessions", row, ["changedFileChanges"]);
        return [fact.walk_seq, { ...fact, changes: values.changedFileChanges ?? [], marks }];
      }),
    );
  }

  private projectNames(paths: readonly RankedPath[], known: ReadonlyMap<string, string>): Map<string, string> {
    const ids = paths.map((path) => path.projectId).filter((id) => !known.has(id));
    if (ids.length === 0) return new Map(known);
    const rows = this.db
      .prepare(`SELECT p.id, p.name FROM ${byIdList("sqlite_autoindex_projects_1", "p")} ON p.id = ids.value`)
      .all(idListJson(ids)) as unknown as Array<{ id: string; name: string }>;
    return new Map([...known, ...rows.map(({ id, name }) => [id, name] as const)]);
  }

  /**
   * The answer's items: each previewed Session from its own row, in one statement. A path is shown as its newest
   * listed Session spelled it, or as its key when none is listed (the index behind).
   */
  private listed(
    ranked: readonly RankedPath[],
    groupBy: HotspotGroup,
    known: ReadonlyMap<string, string>,
    outcomes: boolean,
  ): Hotspot[] {
    const facts = this.facts(
      ranked.flatMap((path) => path.preview.map((row) => row.session_walk_seq)),
      groupBy,
      outcomes,
    );
    const names = this.projectNames(ranked, known);
    // Of the folder's spellings in that Session, the first in byte order.
    const folderSpelling = this.db.prepare(
      `SELECT sp.path_exact FROM ${byRowid("session_paths", "sp")}
       WHERE ${pathsOfSession("?1")} AND sp.counted = 1 AND ${DIRECTORY_KEY} = ? ORDER BY sp.path_exact LIMIT 1`,
    );
    const spelled = (path: RankedPath, newest: PreviewRow): string | undefined => {
      if (groupBy === "file") return newest.path_exact;
      const row = folderSpelling.get(newest.session_walk_seq, path.key) as { path_exact: string } | undefined;
      return row && directoryOf(row.path_exact);
    };
    return ranked.map((path) => {
      const shown = stillListed(path.preview, path.projectId, facts);
      return {
        projectId: path.projectId,
        projectName: names.get(path.projectId)!,
        path: (shown[0] && spelled(path, shown[0])) ?? (path.key || "/"),
        sessionCount: path.sessionCount,
        failedCount: path.failedCount,
        notRunCount: path.notRunCount,
        ...path.rangeCounts,
        lastChangedAt: new Date(path.lastChangedAt).toISOString(),
        recentSessions: shown.map((row) => sessionOf(row, facts)),
      };
    });
  }

  /** `hints` for the read of another answer: it tries the path index too, then reads both in its one snapshot. */
  public hintsBeside(projectId: string, paths: readonly string[], now = Date.now()): BesideRead<HintAnswer> {
    return { ...this.changedPaths, read: () => this.hints(projectId, paths, now) };
  }

  /**
   * What changed lately and ever at the requested paths, each by the key the path index holds it under. In the caller's
   * read transaction, the state first, as `hotspots`. Cost per path: the counted rows of the last `HINT_DAYS` days,
   * plus the rows of the key for its total.
   */
  private hints(projectId: string, paths: readonly string[], now: number): HintAnswer {
    const { readable, completeness } = projectionReadState(this.db, [this.changedPaths], [projectId]);
    if (!readable) return { items: [], completeness };
    const project = this.db
      .prepare("SELECT name, root_path FROM projects WHERE id = ? AND status = 'tracked'")
      .get(projectId) as { name: string; root_path: string } | undefined;
    if (!project) return { items: [], completeness };
    const contexts = [{ name: project.name, rootPath: project.root_path }];
    const requested = new Map<string, string>();
    for (const path of paths) {
      const key = normalizePath(path, contexts);
      if (key && !requested.has(key)) requested.set(key, path);
    }
    const recent = prepared(
      this.db,
      `SELECT COUNT(*) AS session_count, TOTAL(s.status = ${FAILED}) AS failed_count,
         TOTAL(s.status = ${NOT_RUN}) AS not_run_count
       FROM ${throughIndex("idx_session_paths_key", "s")}
       WHERE s.key_hash = ? AND s.counted = 1 AND s.project = ${PROJECT_NUMBER_SQL} AND s.path_key = ? AND s.completed_at >= ?`,
    );
    const total = prepared(
      this.db,
      `SELECT COUNT(*) AS total_count FROM ${throughIndex("idx_session_paths_key", "s")}
       WHERE s.key_hash = ? AND s.key_head = 1 AND s.changed = 1 AND s.project = ${PROJECT_NUMBER_SQL} AND s.path_key = ?`,
    );
    const since = now - HINT_DAYS * 86_400_000;
    const items = [...requested]
      .map(([key, path], position) => {
        const parameters = [this.hash(projectId, key), projectId, key] as const;
        return {
          key,
          path,
          explicit: position < HINT_EXPLICIT_PATHS,
          ...(recent.get(...parameters, since) as {
            session_count: number;
            failed_count: number;
            not_run_count: number;
          }),
          ...(total.get(...parameters) as { total_count: number }),
        };
      })
      .filter((row) => row.total_count > 0 && (row.session_count >= HINT_MIN_SESSIONS || row.explicit))
      .sort((a, b) => b.session_count - a.session_count || compareSqlText(a.key, b.key))
      .map((row) => ({
        path: row.path,
        days: HINT_DAYS,
        sessionCount: row.session_count,
        failedCount: row.failed_count,
        notRunCount: row.not_run_count,
        totalSessions: row.total_count,
      }));
    return { items, completeness };
  }
}
