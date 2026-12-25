import type { DatabaseSync } from "node:sqlite";
import {
  CHANGED_FILE_CHANGE_STATUSES,
  COMPLETE,
  combineCompleteness,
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
  ReportVerificationStatus,
  type CalendarRange,
  type SessionVerificationFilter,
} from "@work-intelligence/core";
import { rangeClauses } from "./query/calendar-range.js";
import type { CursorValue } from "./query/cursor-codec.js";
import {
  clampLimit,
  keyBoundsSql,
  keysetScope,
  readKeysetCursor,
  resumeCursor,
  type KeysetQuery,
  type KeysetRefusal,
  type KeysetSpec,
} from "./query/keyset.js";
import { byIdList, idListJson, perTrackedProject } from "./query/single-candidate.js";
import { SESSION_VERIFICATION_SQL } from "./query/validity.js";
import { throughIndex } from "./database-schema.js";
import type { ProjectionDefinition } from "./projector/projector.js";
import { catchUpForRead, projectionReadState, type BesideRead } from "./projector/read-gate.js";
import { pathHash, renameEnds, SESSION_PATHS } from "./projector/session-paths.js";
import { compareSqlText } from "./sql-text-order.js";
import { normalizePath } from "./search-text.js";

export interface HotspotOptions {
  projectId?: string;
  /** Completed within these days; without it, any time. */
  range?: CalendarRange;
  limit: number;
  groupBy: HotspotGroup;
  /** Only paths (or folders) that contain this text, in any case. */
  q?: string;
  /**
   * False for a reader of the counts and the Session IDs alone (a report's risks): no pass or partial count, no kind of
   * change, and each Session's status as the path index holds it, which does not tell a pass with gaps from a pass.
   */
  outcomes?: false;
}

export interface HotspotAnswer {
  items: Hotspot[];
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

interface Project {
  id: string;
  name: string;
}

interface CountRow {
  path_key: string;
  session_count: number;
  failed_count: number;
  not_run_count: number;
  last_changed_at: number;
}

/** A row of `TOP_SQL`: the counts of one path by the state of each Session's verification. */
interface TalliedRow extends CountRow {
  project_id: string;
  passed_count?: number;
  partial_count?: number;
}

/** A ranked path: its counts as the projection holds them, and the rows of its newest Sessions. */
interface RankedPath {
  project: Project;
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
  session_id: string;
  /** A file's; a folder is spelled from its newest listed Session. */
  path_exact?: string;
  /** As the path index holds it; read only without `outcomes`. */
  verification_status?: ReportVerificationStatus;
}

/** A counted row of one file: a preview row with its place in the newest-first order. */
interface MemberRow extends PreviewRow {
  completed_at: number;
  session_walk_seq: number;
}

interface Fact {
  id: string;
  project_id: string;
  title: string;
  completed_at: string;
  /** Read with `outcomes` only, as the changes are. */
  verification?: SessionVerificationFilter;
  /** What the Session recorded of its files; only read for a file's rows. */
  changes: unknown[];
}

const RECENT_SESSIONS = 5;
/** A longer stored change list is not read: its files are listed without the kind of change. */
const CHANGES_BYTES = 65_536;

/**
 * The counted Sessions of one file, newest completion first, `walk_seq` within one instant: the order and the key of
 * `idx_session_paths_narrow`, so a page is one seek from the cursor.
 */
const HOTSPOT_SESSIONS: KeysetSpec<MemberRow> = {
  ...KEYSET_CURSOR_SHAPES.hotspotSessions,
  class: "display",
  columns: [
    { sql: "s.completed_at", direction: "desc", kind: "integer", read: (row) => row.completed_at },
    { sql: "s.session_walk_seq", direction: "desc", kind: "integer", read: (row) => row.session_walk_seq },
  ],
  defaultLimit: 20,
  maxLimit: 100,
};
/** The rows `path_stats` counts, exactly the predicate of `idx_session_paths_narrow`. */
const COUNTED = "key_head = 1 AND role = 'changed' AND file_count <= 20";
/** The counts of the rows of `touched` per (project, path), the first `?` of them in `RANK_SQL`'s order. */
const RANK_SQL = "session_count DESC, failed_count DESC, last_changed_at DESC, path_key ASC, project_id ASC";
/**
 * One row per (project, path) of the rows of `touched`. `outcomes` adds the passes and partial passes; a row's state is
 * then filtered on, which steps less than adding up a comparison for each of four states.
 */
function topSql(outcomes: boolean): string {
  const count = (state: SessionVerificationFilter) =>
    outcomes ? `COUNT(*) FILTER (WHERE verification = '${state}')` : `SUM(verification = '${state}')`;
  const passes = outcomes ? `${count("passed")} AS passed_count, ${count("partial")} AS partial_count,` : "";
  return `SELECT project_id, path_key, COUNT(*) AS session_count, ${passes}
    ${count("failed")} AS failed_count, ${count("not_run")} AS not_run_count, MAX(completed_at) AS last_changed_at
  FROM touched GROUP BY project_id, path_key`;
}
const HINT_MIN_SESSIONS = 3;
const HINT_DAYS = 30;
const HINT_EXPLICIT_PATHS = 3;

// rtrim(key, <key without "/">) strips the file name; the second rtrim drops the trailing slash.
const DIRECTORY_KEY = `CASE WHEN instr(sp.path_key, '/') > 0
  THEN rtrim(rtrim(sp.path_key, replace(sp.path_key, '/', '')), '/') ELSE '.' END`;

/** `COUNTED` over the columns of `alias`. */
function counted(alias: string): string {
  return COUNTED.split(" AND ")
    .map((term) => `${alias}.${term}`)
    .join(" AND ");
}

/** The folder a stored spelling is in, "." for a file at the top. */
function directoryOf(path: string): string {
  const cut = path.lastIndexOf("/");
  if (cut < 0) return ".";
  return cut === 0 ? "/" : path.slice(0, cut);
}

/** Count, failures, newest change, then path and project (#657). */
function byRank(a: RankedPath, b: RankedPath): number {
  return (
    b.sessionCount - a.sessionCount ||
    b.failedCount - a.failedCount ||
    b.lastChangedAt - a.lastChangedAt ||
    compareSqlText(a.key, b.key) ||
    compareSqlText(a.project.id, b.project.id)
  );
}

function rankedPath(project: Project, row: CountRow): RankedPath {
  return {
    project,
    key: row.path_key,
    sessionCount: row.session_count,
    failedCount: row.failed_count,
    notRunCount: row.not_run_count,
    lastChangedAt: row.last_changed_at,
    preview: [],
  };
}

function tallied(project: Project, row: TalliedRow): RankedPath {
  return {
    ...rankedPath(project, row),
    ...(row.passed_count === undefined
      ? {}
      : { rangeCounts: { passedCount: row.passed_count, partialCount: row.partial_count! } }),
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
  facts: ReadonlyMap<string, Fact>,
): Row[] {
  return rows.filter((row) => facts.get(row.session_id)?.project_id === projectId);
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

function sessionOf(row: PreviewRow, facts: ReadonlyMap<string, Fact>): HotspotSession {
  const fact = facts.get(row.session_id)!;
  const change = row.path_exact === undefined ? undefined : changeOf(fact.changes, row.path_exact);
  return {
    id: fact.id,
    title: fact.title,
    completedAt: fact.completed_at,
    verificationStatus: fact.verification ?? row.verification_status!,
    ...(change === undefined ? {} : { change }),
  };
}

export class HotspotRepository {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly projection: ProjectionDefinition = SESSION_PATHS,
    private readonly hash = pathHash,
  ) {}

  /** One bounded try to apply what the path index has not, before the transaction that reads it. */
  public catchUp(readOnly: boolean): void {
    catchUpForRead(this.db, [this.projection], { readOnly });
  }

  /**
   * The paths changed by the most Sessions. In the caller's read transaction, the state first: while the path index is
   * unreadable none of its tables is read. Each previewed Session is checked against its own row, and left out when it
   * is gone, voided or another project's; the counts are the index's. Cost, R the `session_paths`
   * rows of the Sessions completed in the range:
   *   files, all time      the first `limit` rows of each project in rank order, then per listed path one seek of
   *                        `RECENT_SESSIONS` rows;
   *   files, a range       about 60 per R, then the same seek inside the range;
   *   folders, any range   about 120 per R (all of them without a range: a Session counts once per folder, which the
   *                        counts per file cannot give).
   * A range also reads the verification of each of its Sessions once. `q` is checked on each of the R rows before they
   * are counted, so it never reads more than the same range without it; over all time it reads every Session.
   */
  public hotspots(options: HotspotOptions): HotspotAnswer {
    const projects = this.trackedProjects(options.projectId);
    const state = projectionReadState(
      this.db,
      [this.projection],
      projects.map((project) => project.id),
    );
    if (!state.readable) return { items: [], completeness: state.completeness };
    const { range, groupBy } = options;
    const allTime = range?.start === undefined && range?.end === undefined && options.q === undefined;
    let ranked: RankedPath[];
    if (groupBy === "directory") ranked = this.folders(projects, options);
    else {
      ranked = allTime ? this.allTimeFiles(projects, options.limit) : this.rangeFiles(projects, options);
      this.addNewest(ranked, range, options.outcomes !== false);
    }
    return { items: this.listed(ranked, groupBy, options.outcomes !== false), completeness: state.completeness };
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
    const state = projectionReadState(this.db, [this.projection], [projectId]);
    if (!state.readable) {
      const kept = options.cursor === undefined ? {} : { nextCursor: options.cursor };
      return { items: [], completeness: { ...state.completeness, ...kept } as Completeness };
    }
    const limit = clampLimit(HOTSPOT_SESSIONS, options.limit);
    // A path no Session can have recorded has no rows.
    const rows =
      exact === undefined
        ? []
        : this.newestRows<MemberRow>(", s.completed_at, s.session_walk_seq", range, after)(projectId, key, limit + 1);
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
      page.map((row) => row.session_id),
      "file",
      true,
    );
    return {
      items: stillListed(page, projectId, facts).map((row) => sessionOf(row, facts)),
      completeness: combineCompleteness(paged, state.completeness.state === "pending" ? [state.completeness] : []),
    };
  }

  /** `path_stats` per project, merged: the first `limit` of each are all that can be among the first `limit` of all. */
  private allTimeFiles(projects: readonly Project[], limit: number): RankedPath[] {
    const top = this.db.prepare(
      `SELECT path_key, session_count, failed_count, not_run_count, last_changed_at
       FROM ${throughIndex("idx_path_stats_rank", "ranked")} WHERE project_id = ?
       ORDER BY session_count DESC, failed_count DESC, last_changed_at DESC, path_key ASC LIMIT ?`,
    );
    return projects
      .flatMap((project) =>
        (top.all(project.id, limit) as unknown as CountRow[]).map((row) => rankedPath(project, row)),
      )
      .sort(byRank)
      .slice(0, limit);
  }

  /** The Sessions of the range drive, each through its own rows by their primary key. */
  private rangeFiles(projects: readonly Project[], options: HotspotOptions): RankedPath[] {
    const source = this.sessionRows(options, "sp.path_key");
    const statement = this.db.prepare(
      `WITH touched AS NOT MATERIALIZED (${source.sql}) ${topSql(options.outcomes !== false)} ORDER BY ${RANK_SQL} LIMIT ?`,
    );
    const rows = statement.all(...source.parameters, options.limit) as unknown as TalliedRow[];
    const byId = new Map(projects.map((project) => [project.id, project]));
    return rows.map((row) => tallied(byId.get(row.project_id)!, row));
  }

  /** As `rangeFiles`, a Session once per folder, and the newest Sessions of each listed folder from the same rows. */
  private folders(projects: readonly Project[], options: HotspotOptions): RankedPath[] {
    const source = this.sessionRows(options, DIRECTORY_KEY);
    const statement = this.db.prepare(
      `WITH touched AS (${source.sql.replace("SELECT", "SELECT DISTINCT")}),
         top AS (${topSql(true)} ORDER BY ${RANK_SQL} LIMIT ?),
         recent AS (
           SELECT t.project_id, t.path_key, t.session_id,
                  ROW_NUMBER() OVER (PARTITION BY t.project_id, t.path_key
                    ORDER BY t.completed_at DESC, t.session_walk_seq DESC) AS position
           FROM touched t WHERE (t.project_id, t.path_key) IN (SELECT project_id, path_key FROM top)
         ),
         latest AS (SELECT * FROM recent WHERE position <= ?)
         SELECT top.project_id, top.path_key, top.session_count, top.passed_count, top.partial_count,
                top.failed_count, top.not_run_count, top.last_changed_at, latest.session_id
         FROM latest CROSS JOIN top ON +top.path_key = latest.path_key AND +top.project_id = latest.project_id
         ORDER BY top.session_count DESC, top.failed_count DESC, top.last_changed_at DESC, top.path_key ASC,
                  top.project_id ASC, latest.position ASC`,
    );
    const rows = statement.all(...source.parameters, options.limit, RECENT_SESSIONS) as unknown as Array<
      TalliedRow & { session_id: string }
    >;
    const byProject = new Map(projects.map((project) => [project.id, project]));
    const ranked: RankedPath[] = [];
    let current: RankedPath | undefined;
    for (const row of rows) {
      if (!current || current.project.id !== row.project_id || current.key !== row.path_key) {
        current = tallied(byProject.get(row.project_id)!, row);
        ranked.push(current);
      }
      current.preview.push({ session_id: row.session_id });
    }
    return ranked;
  }

  /**
   * The counted rows of the live Sessions completed in the range, the Sessions driving (`perTrackedProject`; a
   * project's scope is a check on the listed project, so the other projects' Sessions are never sought), so the range
   * is part of each project's seek. `sp.path_key` or a folder of it is `key`; the project is the Session's own.
   * `verification` is the path index's status, or with `outcomes` the Session's state, worked out once per Session:
   * `LIMIT -1` keeps SQLite from moving it to each path.
   */
  private sessionRows(options: HotspotOptions, key: string): { sql: string; parameters: string[] } {
    const q = options.q === undefined ? undefined : pathNeedle(options.q);
    const period = rangeClauses("s.completed_at", options.range);
    const given = options.projectId !== undefined;
    const outcomes = options.outcomes !== false;
    const sessions = perTrackedProject("idx_sessions_project_voided_completed", "s", given);
    const live = `s.voided_at IS NULL ${period.clauses.map((clause) => `AND ${clause}`).join(" ")}`;
    const paths = throughIndex("sqlite_autoindex_session_paths_1", "sp");
    // Only a sigma can be sought in the wrong form, so other filters read the key as it is.
    const sought = q?.includes("\u03c3") ? `replace(${key}, char(962), char(963))` : key;
    const matching = q === undefined ? "" : ` AND instr(${sought}, ?) > 0`;
    const project = outcomes ? "live.project_id" : "s.project_id";
    const status = outcomes ? "live.verification" : "sp.verification_status AS verification";
    const from = outcomes
      ? `(SELECT s.id, s.project_id, ${SESSION_VERIFICATION_SQL("s")} AS verification
            FROM ${sessions} WHERE ${live} LIMIT -1) live
          CROSS JOIN ${paths} ON sp.session_id = live.id
          WHERE ${counted("sp")}${matching}`
      : `${sessions} CROSS JOIN ${paths} ON sp.session_id = s.id
          WHERE ${live} AND ${counted("sp")}${matching}`;
    return {
      sql: `SELECT ${project}, ${key} AS path_key, sp.session_id, sp.completed_at, sp.session_walk_seq, ${status}
            FROM ${from}`,
      parameters: [...(given ? [options.projectId!] : []), ...period.parameters, ...(q === undefined ? [] : [q])],
    };
  }

  /** The newest rows of each listed file inside the range. */
  private addNewest(ranked: readonly RankedPath[], range: CalendarRange | undefined, outcomes: boolean): void {
    const newest = this.newestRows<PreviewRow>(outcomes ? "" : ", s.verification_status", range, undefined);
    for (const path of ranked) path.preview = newest(path.project.id, path.key, RECENT_SESSIONS);
  }

  /**
   * The counted rows of one file inside the range and after `after`, newest first: one seek of the index that holds
   * only counted rows, and as many rows as asked for. `position` names the columns a caller reads beyond a preview's.
   */
  private newestRows<Row extends PreviewRow>(
    position: "" | ", s.verification_status" | ", s.completed_at, s.session_walk_seq",
    range: CalendarRange | undefined,
    after: readonly CursorValue[] | undefined,
  ): (projectId: string, key: string, limit: number) => Row[] {
    const bounds = keyBoundsSql(HOTSPOT_SESSIONS.columns, instants(range), after);
    const statement = this.db.prepare(
      `SELECT s.session_id, s.path_exact${position}
       FROM ${throughIndex("idx_session_paths_narrow", "s")}
       WHERE s.key_hash = ? AND ${counted("s")} AND s.project_id = ? AND s.path_key = ? ${bounds.sql}
       ORDER BY s.completed_at DESC, s.session_walk_seq DESC LIMIT ?`,
    );
    return (projectId, key, limit) =>
      statement.all(this.hash(projectId, key), projectId, key, ...bounds.parameters, limit) as unknown as Row[];
  }

  /** The row of each of the Sessions that is live, in one statement; a file's rows also need what was done to it. */
  private facts(sessionIds: readonly string[], groupBy: HotspotGroup, outcomes: boolean): Map<string, Fact> {
    const json = "s.changed_file_changes_json";
    const changes =
      groupBy === "file"
        ? `CASE WHEN octet_length(${json}) <= ${CHANGES_BYTES} AND json_valid(${json}) THEN ${json} END`
        : "NULL";
    const read = outcomes
      ? `, ${SESSION_VERIFICATION_SQL("s")} AS verification,
           ${changes} AS changes_json`
      : "";
    const rows = this.db
      .prepare(
        `SELECT s.id, s.project_id, s.title, s.completed_at${read}
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value WHERE s.voided_at IS NULL`,
      )
      .all(idListJson(sessionIds)) as unknown as Array<Omit<Fact, "changes"> & { changes_json: unknown }>;
    return new Map(
      rows.map(({ changes_json, ...fact }) => {
        const listed: unknown = typeof changes_json === "string" ? JSON.parse(changes_json) : [];
        return [fact.id, { ...fact, changes: Array.isArray(listed) ? listed : [] }];
      }),
    );
  }

  private trackedProjects(projectId: string | undefined): Project[] {
    const only = projectId === undefined ? "" : " AND p.id = ?";
    return this.db
      .prepare(`SELECT p.id, p.name FROM projects p WHERE p.status = 'tracked'${only} ORDER BY p.id`)
      .all(...(projectId === undefined ? [] : [projectId])) as unknown as Project[];
  }

  /**
   * The answer's items: each previewed Session from its own row, in one statement. A path is shown as its newest
   * listed Session spelled it, or as its key when none is listed (the index behind).
   */
  private listed(ranked: readonly RankedPath[], groupBy: HotspotGroup, outcomes: boolean): Hotspot[] {
    const facts = this.facts(
      ranked.flatMap((path) => path.preview.map((row) => row.session_id)),
      groupBy,
      outcomes,
    );
    // Of the folder's spellings in that Session, the first in byte order.
    const folderSpelling = this.db.prepare(
      `SELECT sp.path_exact FROM ${throughIndex("sqlite_autoindex_session_paths_1", "sp")}
       WHERE sp.session_id = ? AND ${counted("sp")} AND ${DIRECTORY_KEY} = ? ORDER BY sp.path_exact LIMIT 1`,
    );
    const spelled = (path: RankedPath, newest: PreviewRow): string | undefined => {
      if (groupBy === "file") return newest.path_exact;
      const row = folderSpelling.get(newest.session_id, path.key) as { path_exact: string } | undefined;
      return row && directoryOf(row.path_exact);
    };
    return ranked.map((path) => {
      const shown = stillListed(path.preview, path.project.id, facts);
      return {
        projectId: path.project.id,
        projectName: path.project.name,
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
    return { projection: this.projection, read: () => this.hints(projectId, paths, now) };
  }

  /**
   * What changed lately and ever at the requested paths, each by the key the path index holds it under. In the caller's
   * read transaction, the state first, as `hotspots`. Cost per path: the counted rows of the last `HINT_DAYS` days,
   * plus the rows of the key for its total.
   */
  private hints(projectId: string, paths: readonly string[], now: number): HintAnswer {
    const { readable, completeness } = projectionReadState(this.db, [this.projection], [projectId]);
    if (!readable) return { items: [], completeness };
    const project = this.db
      .prepare("SELECT name, root_path FROM projects WHERE id = ? AND status = 'tracked'")
      .get(projectId) as { name: string; root_path: string } | undefined;
    if (!project) return { items: [], completeness };
    const contexts = [{ name: project.name, rootPath: project.root_path }];
    const requested = new Map<string, string>();
    for (const path of paths) {
      const exact = pathExact(normalizePath(path, contexts));
      const key = exact === undefined ? undefined : pathKey(exact);
      if (key !== undefined && !requested.has(key)) {
        requested.set(key, path);
      }
    }
    const recent = this.db.prepare(
      `SELECT COUNT(*) AS session_count, TOTAL(s.verification_status = 'failed') AS failed_count,
         TOTAL(s.verification_status = 'not_run') AS not_run_count
       FROM ${throughIndex("idx_session_paths_narrow", "s")}
       WHERE s.key_hash = ? AND ${counted("s")} AND s.project_id = ? AND s.path_key = ? AND s.completed_at >= ?`,
    );
    const total = this.db.prepare(
      `SELECT COUNT(*) AS total_count FROM ${throughIndex("idx_session_paths_key", "s")}
       WHERE s.key_hash = ? AND s.key_head = 1 AND s.role = 'changed' AND s.project_id = ? AND s.path_key = ?`,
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
