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
import { byIdList, idListJson, perTrackedProject, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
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
 * "查詢計畫不依賴統計").
 */
function touchedSessionsSql(key: string, filters: string[]): string {
  return `SELECT DISTINCT sp.project_id, ${key} AS path, s.id AS session_id, s.title AS session_title,
            s.completed_at, COALESCE(json_extract(s.verification_json, '$.status'), 'not_supplied') AS status
          FROM ${perTrackedProject("idx_sessions_project_voided_completed", "s")}
          CROSS JOIN ${throughIndex("idx_search_paths_doc", "sp")} ON sp.doc_type = 'session' AND sp.doc_id = s.id
          WHERE sp.weight >= 1 AND s.voided_at IS NULL ${filters.map((filter) => `AND ${filter}`).join(" ")}`;
}

export class HotspotRepository {
  public constructor(private readonly db: DatabaseSync) {}

  public hotspots(options: HotspotOptions): Hotspot[] {
    const filters: string[] = [];
    const parameters: Array<string | number> = [];
    if (options.projectId) {
      filters.push("tracked.value = ?");
      parameters.push(options.projectId);
    }
    const period = rangeClauses("s.completed_at", options.range);
    filters.push(...period.clauses);
    parameters.push(...period.parameters);
    const key = options.groupBy === "directory" ? DIRECTORY_KEY : "sp.path";
    // project_id breaks the last tie: without it two projects with the same path and counts interleave (#657).
    const rows = this.db
      .prepare(
        `WITH touched AS (${touchedSessionsSql(key, filters)}),
         top AS (
           SELECT project_id, path, COUNT(*) AS session_count, SUM(status = 'failed') AS failed_count,
                  SUM(status = 'not_run') AS not_run_count, MAX(completed_at) AS last_changed_at
           FROM touched GROUP BY project_id, path
           ORDER BY session_count DESC, failed_count DESC, last_changed_at DESC, path ASC, project_id ASC
           LIMIT ?
         ),
         recent AS (
           SELECT t.*, ROW_NUMBER() OVER (path_window ORDER BY t.completed_at DESC, t.session_id) AS position,
                  COUNT(*) OVER path_window AS session_count, SUM(t.status = 'failed') OVER path_window AS failed_count,
                  SUM(t.status = 'not_run') OVER path_window AS not_run_count,
                  MAX(t.completed_at) OVER path_window AS last_changed_at
           FROM touched t WHERE (t.project_id, t.path) IN (SELECT project_id, path FROM top)
           WINDOW path_window AS (PARTITION BY t.project_id, t.path)
         )
         SELECT project_id, (SELECT name FROM projects WHERE id = recent.project_id) AS project_name, path,
                session_count, failed_count, not_run_count, last_changed_at, session_id, session_title,
                completed_at, status
         FROM recent WHERE position <= ?
         ORDER BY session_count DESC, failed_count DESC, last_changed_at DESC, path ASC, project_id ASC, position ASC`,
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
           WHERE sp.doc_type = 'session' AND sp.project_id = ? AND ${TRACKED_PROJECT_SQL("sp")} AND s.voided_at IS NULL
           GROUP BY sp.path, s.id
         )
         SELECT path, SUM(recent) AS session_count, SUM(recent AND status = 'failed') AS failed_count,
                SUM(recent AND status = 'not_run') AS not_run_count, COUNT(*) AS total_count
         FROM touched GROUP BY path
         ORDER BY session_count DESC, path ASC`,
      )
      .all(JSON.stringify(normalized.map((path) => [path, pathBasename(path)])), since, projectId) as Array<{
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
