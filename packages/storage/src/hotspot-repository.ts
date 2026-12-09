import type { DatabaseSync } from "node:sqlite";
import type {
  Hotspot,
  HotspotGroup,
  HotspotHint,
  HotspotSession,
  ReportVerificationStatus,
  CalendarRange,
} from "@work-intelligence/core";
import { rangeClauses } from "./query/calendar-range.js";
import { byIdList, idListJson, perTrackedProject, GIVEN_PROJECT_TRACKED_SQL } from "./query/single-candidate.js";
import { throughIndex } from "./database-schema.js";
import { normalizePath, pathBasename, projectRelativePath } from "./search-text.js";
import { parseChangedFiles } from "./session-record-codecs.js";

export interface HotspotOptions {
  projectId?: string;
  /** Completed within these days; without it, any time. */
  range?: CalendarRange;
  limit: number;
  groupBy: HotspotGroup;
}

interface HotspotRow {
  project_id: string;
  project_name: string;
  path: string;
  session_count: number;
  failed_count: number;
  not_run_count: number;
  last_changed_at: string;
  session_id: string;
  session_title: string;
  completed_at: string;
  status: ReportVerificationStatus;
}

const RECENT_SESSIONS = 5;
const HINT_MIN_SESSIONS = 3;
const HINT_DAYS = 30;
const HINT_EXPLICIT_PATHS = 3;

// rtrim(path, <path without "/">) strips the file name; the second rtrim drops the trailing slash.
const DIRECTORY_KEY = `CASE WHEN instr(sp.path, '/') > 0
  THEN rtrim(rtrim(sp.path, replace(sp.path, '/', '')), '/') ELSE '.' END`;

/**
 * The live Sessions of the tracked projects drive (`perTrackedProject`; a project's scope is a check on the listed
 * project, so the other projects' Sessions are never sought), each project's through its (project, voided, completed)
 * index so a period is part of the seek, then each Session's paths through their document index (docs/architecture.md,
 * "資料庫沒有規劃器統計").
 */
function touchedSessionsSql(key: string, filters: string[], given: boolean): string {
  return `SELECT DISTINCT sp.project_id, ${key} AS path, s.id AS session_id, s.title AS session_title,
            s.completed_at, COALESCE(json_extract(s.verification_json, '$.status'), 'not_supplied') AS status
          FROM ${perTrackedProject("idx_sessions_project_voided_completed", "s", given)}
          CROSS JOIN ${throughIndex("idx_search_paths_doc", "sp")} ON sp.doc_type = 'session' AND sp.doc_id = s.id
          WHERE sp.weight >= 1 AND s.voided_at IS NULL ${filters.map((filter) => `AND ${filter}`).join(" ")}`;
}

export class HotspotRepository {
  public constructor(private readonly db: DatabaseSync) {}

  public hotspots(options: HotspotOptions): Hotspot[] {
    const filters: string[] = [];
    const parameters: Array<string | number> = [];
    if (options.projectId) parameters.push(options.projectId);
    const period = rangeClauses("s.completed_at", options.range);
    filters.push(...period.clauses);
    parameters.push(...period.parameters);
    const key = options.groupBy === "directory" ? DIRECTORY_KEY : "sp.path";
    // The ranking reads the touched (project, path, Session) rows twice: grouped into the top paths (a sort of the rows,
    // then of the groups), and numbered newest first inside the top paths only (a sort of those rows). The few rows kept
    // per path (`latest`, at most RECENT_SESSIONS each) are matched to their path's counts by a scan of `top` per row,
    // whose `+` keys leave SQLite no index to build on it: with an automatic index the statistics decided whether to build
    // one, and recomputing the counts as window aggregates over every row of the top paths cost more than both. The scan
    // compares the path first, which rejects a row of another path in one comparison where the project, shared by most
    // top paths, rarely does (2,670 fewer VM steps for the bench's 100 kept rows against 20 paths). Each kept row then seeks its
    // project's name by key, after the scan so the seek runs once per row kept (a correlated subquery cost 8 VM steps more a row).
    // project_id breaks the last tie: without it two projects with the same path and counts interleave (#657).
    const rows = this.db
      .prepare(
        `WITH touched AS (${touchedSessionsSql(key, filters, options.projectId !== undefined)}),
         top AS (
           SELECT project_id, path, COUNT(*) AS session_count, SUM(status = 'failed') AS failed_count,
                  SUM(status = 'not_run') AS not_run_count, MAX(completed_at) AS last_changed_at
           FROM touched GROUP BY project_id, path
           ORDER BY session_count DESC, failed_count DESC, last_changed_at DESC, path ASC, project_id ASC
           LIMIT ?
         ),
         recent AS (
           SELECT t.project_id, t.path, t.session_id, t.session_title, t.completed_at, t.status,
                  ROW_NUMBER() OVER (PARTITION BY t.project_id, t.path ORDER BY t.completed_at DESC, t.session_id)
                    AS position
           FROM touched t WHERE (t.project_id, t.path) IN (SELECT project_id, path FROM top)
         ),
         latest AS (SELECT * FROM recent WHERE position <= ?)
         SELECT top.project_id, row_project.name AS project_name, top.path, top.session_count,
                top.failed_count, top.not_run_count, top.last_changed_at, latest.session_id, latest.session_title,
                latest.completed_at, latest.status
         FROM latest CROSS JOIN top ON +top.path = latest.path AND +top.project_id = latest.project_id
         CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "row_project")} ON row_project.id = top.project_id
         ORDER BY top.session_count DESC, top.failed_count DESC, top.last_changed_at DESC, top.path ASC,
                  top.project_id ASC, latest.position ASC`,
      )
      .all(...parameters, options.limit, RECENT_SESSIONS) as unknown as HotspotRow[];

    const hotspots: Hotspot[] = [];
    let current: Hotspot | undefined;
    for (const row of rows) {
      if (!current || current.projectId !== row.project_id || current.path !== row.path) {
        current = {
          projectId: row.project_id,
          projectName: row.project_name,
          path: row.path,
          sessionCount: row.session_count,
          failedCount: row.failed_count,
          notRunCount: row.not_run_count,
          lastChangedAt: row.last_changed_at,
          recentSessions: [],
        };
        hotspots.push(current);
      }
      const session: HotspotSession = {
        id: row.session_id,
        title: row.session_title,
        completedAt: row.completed_at,
        verificationStatus: row.status,
      };
      current.recentSessions.push(session);
    }
    return this.withDisplayPaths(hotspots, options.groupBy);
  }

  public hints(projectId: string, paths: readonly string[], now = Date.now()): HotspotHint[] {
    const project = this.db.prepare("SELECT name, root_path FROM projects WHERE id = ?").get(projectId) as
      { name: string; root_path: string } | undefined;
    if (!project || paths.length === 0) {
      return [];
    }
    const contexts = [{ name: project.name, rootPath: project.root_path }];
    const requested = new Map<string, string>();
    for (const path of paths) {
      const key = normalizePath(path, contexts);
      if (key && !requested.has(key)) {
        requested.set(key, path);
      }
    }
    const normalized = [...requested.keys()];
    if (normalized.length === 0) {
      return [];
    }
    const explicit = new Set(normalized.slice(0, HINT_EXPLICIT_PATHS));
    const since = new Date(now - HINT_DAYS * 86_400_000).toISOString();
    const rows = this.db
      .prepare(
        `WITH requested AS (
           SELECT json_extract(value, '$[0]') AS path, json_extract(value, '$[1]') AS basename FROM json_each(?)
         ),
         touched AS (
           SELECT sp.path, s.id, MIN(sp.weight) >= 1 AND s.completed_at >= ? AS recent,
                  COALESCE(json_extract(s.verification_json, '$.status'), 'not_supplied') AS status
           FROM requested r
           CROSS JOIN ${throughIndex("idx_search_paths_basename", "sp")} ON sp.basename = r.basename AND sp.path = r.path
           CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = sp.doc_id
           WHERE sp.doc_type = 'session' AND sp.project_id = ? AND ${GIVEN_PROJECT_TRACKED_SQL} AND s.voided_at IS NULL
           GROUP BY sp.path, s.id
         )
         SELECT path, SUM(recent) AS session_count, SUM(recent AND status = 'failed') AS failed_count,
                SUM(recent AND status = 'not_run') AS not_run_count, COUNT(*) AS total_count
         FROM touched GROUP BY path
         ORDER BY session_count DESC, path ASC`,
      )
      .all(JSON.stringify(normalized.map((path) => [path, pathBasename(path)])), since, projectId, projectId) as Array<{
      path: string;
      session_count: number;
      failed_count: number;
      not_run_count: number;
      total_count: number;
    }>;
    return rows
      .filter((row) => row.session_count >= HINT_MIN_SESSIONS || explicit.has(row.path))
      .map((row) => ({
        path: requested.get(row.path) ?? row.path,
        days: HINT_DAYS,
        sessionCount: row.session_count,
        failedCount: row.failed_count,
        notRunCount: row.not_run_count,
        totalSessions: row.total_count,
      }));
  }

  private withDisplayPaths(hotspots: Hotspot[], groupBy: HotspotGroup): Hotspot[] {
    const sessionIds = hotspots.flatMap((hotspot) => hotspot.recentSessions.slice(0, 1).map((session) => session.id));
    if (sessionIds.length === 0) {
      return hotspots;
    }
    const rows = this.db
      .prepare(
        `SELECT s.id, s.changed_files_json, p.name, p.root_path
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
         CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = s.project_id`,
      )
      .all(idListJson(sessionIds)) as Array<{
      id: string;
      changed_files_json: string;
      name: string;
      root_path: string;
    }>;
    const spellings = new Map<string, Map<string, string>>();
    for (const row of rows) {
      const contexts = [{ name: row.name, rootPath: row.root_path }];
      const bySession = new Map<string, string>();
      for (const raw of parseChangedFiles(row.changed_files_json)) {
        const relative = projectRelativePath(raw, contexts);
        if (!relative) {
          continue;
        }
        const display =
          groupBy === "directory"
            ? relative.includes("/")
              ? relative.slice(0, relative.lastIndexOf("/"))
              : "."
            : relative;
        bySession.set(display.toLowerCase(), display);
      }
      spellings.set(row.id, bySession);
    }
    return hotspots.map((hotspot) => {
      const display = spellings.get(hotspot.recentSessions[0]?.id ?? "")?.get(hotspot.path);
      return display ? { ...hotspot, path: display } : hotspot;
    });
  }
}
