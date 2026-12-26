import type { DatabaseSync } from "node:sqlite";
import type { RelatedWorkResult } from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import { parseChangedFiles } from "./session-record-codecs.js";
import { normalizePath, type PathContext } from "./search-text.js";
import { isDatabaseSchemaChangedError } from "./schema-write-gate.js";
import { runImmediateTransaction, runReadTransaction } from "./sqlite-transaction.js";
import { throughIndex } from "./database-schema.js";
import { idListJson } from "./query/single-candidate.js";
import { LIVE_LINK_SQL } from "./query/validity.js";

type Source = {
  id: string;
  project_id: string;
  name: string;
  root_path: string;
  changed_files_json: string;
  changed_files_confirmed: number;
};
type Hit = { id: string; shared: number; examined: number };
const RESULT_LIMIT = 5;

/**
 * The best Sessions of the source's files F by (files shared, Jaccard, newest, id), and how many share any. A posting
 * stands for an eligible Session (`rebuildPaths`), so eligibility holds before the grouping makes the Sessions distinct
 * and the grouping before the LIMIT. With `shared` equal, shared / (|F| + n - shared) grows as n, the Session's number
 * of files, falls: the Jaccard order is `path_count` ascending, in integers. Cost: one index row per posting of F.
 * Parameters: F, the project, the Sessions left out, the limit.
 */
const RANKED_SQL = `WITH hits AS MATERIALIZED (
    SELECT sp.doc_id, sp.path_count, sp.doc_date, COUNT(*) AS shared
    FROM json_each(?) wanted
    CROSS JOIN ${throughIndex("idx_related_work_project_path", "sp")} ON sp.project_id = ? AND sp.path = wanted.value
    WHERE sp.doc_id NOT IN (SELECT value FROM json_each(?))
    GROUP BY sp.doc_id)
  SELECT doc_id AS id, shared, (SELECT COUNT(*) FROM hits) AS examined FROM hits
  ORDER BY shared DESC, path_count, doc_date DESC, doc_id LIMIT ?`;

/** The Sessions a live link joins to the bound one, either way. */
const LINKED_SQL = `SELECT l.related_session_id AS id FROM session_links l WHERE l.session_id = ? AND ${LIVE_LINK_SQL("l")}
  UNION SELECT l.session_id FROM session_links l WHERE l.related_session_id = ? AND ${LIVE_LINK_SQL("l")}`;

function paths(json: string, context: PathContext[]): Set<string> {
  return new Set(
    parseChangedFiles(json)
      .map((p) => normalizePath(p, context))
      .filter((p) => Boolean(p) && !/^(?:\/|[a-z]:\/)/i.test(p)),
  );
}

export class RelatedWorkService {
  public constructor(private readonly db: DatabaseSync) {}

  public get(sessionId: string): RelatedWorkResult {
    const result: RelatedWorkResult = {
      outcome: "related_work",
      sessionId,
      state: "unavailable",
      reason: "source_unavailable",
      coverage: { partial: false, examined: 0 },
      items: [],
    };
    // The Session and its project are each read by their own key in a statement of their own: joined, the planner
    // statistics chose between the two unique indexes on the Session id and between a seek and a scan of `projects`.
    const session = this.db
      .prepare(
        "SELECT id,project_id,changed_files_json,changed_files_confirmed FROM sessions WHERE id=? AND voided_at IS NULL",
      )
      .get(sessionId) as Omit<Source, "name" | "root_path"> | undefined;
    const project =
      session &&
      (this.db
        .prepare("SELECT name,root_path FROM projects WHERE id=? AND status='tracked'")
        .get(session.project_id) as Pick<Source, "name" | "root_path"> | undefined);
    if (!session || !project) return result;
    const source: Source = { ...session, ...project };
    if (!source.changed_files_confirmed) return { ...result, reason: "files_unconfirmed" };
    const raw = parseChangedFiles(source.changed_files_json);
    if (raw.length > 20) return { ...result, reason: "too_many_files" };
    const context = [{ name: source.name, rootPath: source.root_path }];
    const focus = paths(source.changed_files_json, context);
    if (!focus.size) return { ...result, reason: "no_files" };
    const synced = this.syncPaths(source.project_id, context);
    return runReadTransaction(this.db, () => {
      const linked = (this.db.prepare(LINKED_SQL).all(sessionId, sessionId) as Array<{ id: string }>).map(
        ({ id }) => id,
      );
      const hits = this.db
        .prepare(RANKED_SQL)
        .all(
          JSON.stringify([...focus]),
          source.project_id,
          idListJson([sessionId, ...linked, ...(synced ? [] : this.unsynced(source.project_id))]),
          RESULT_LIMIT,
        ) as unknown as Hit[];
      const files = this.db.prepare("SELECT path FROM related_work_paths WHERE doc_id = ? ORDER BY path");
      const header = this.db.prepare("SELECT title, completed_at FROM sessions WHERE id = ?");
      return {
        ...result,
        state: "ready",
        reason: undefined,
        coverage: { partial: !synced, examined: hits[0]?.examined ?? 0 },
        items: hits.map(({ id, shared }) => {
          const { title, completed_at } = header.get(id) as { title: string; completed_at: string };
          const sharedPaths = (files.all(id) as Array<{ path: string }>)
            .map(({ path }) => path)
            .filter((p) => focus.has(p));
          return {
            id,
            title: truncateText(title, 160),
            completedAt: completed_at,
            sharedCount: shared,
            sharedPaths: sharedPaths.slice(0, 3).map((p) => truncateText(p, 240)),
            pathsOmitted: Math.max(shared - 3, 0),
          };
        }),
      };
    });
  }

  /** Whether the postings are those of the project's Sessions now. */
  private syncPaths(projectId: string, context: PathContext[]): boolean {
    if (this.unsynced(projectId, 1).length === 0) return true;
    try {
      this.rebuildPaths(projectId, context);
      return true;
    } catch (error) {
      // A read must not fail because the write lock refuses this build: serve the postings of the settled Sessions.
      if (!isDatabaseSchemaChangedError(error)) throw error;
      return false;
    }
  }

  private unsynced(projectId: string, limit = -1): string[] {
    return (
      this.db
        .prepare("SELECT session_id AS id FROM related_work_dirty WHERE project_id=? LIMIT ?")
        .all(projectId, limit) as Array<{
        id: string;
      }>
    ).map(({ id }) => id);
  }

  private rebuildPaths(projectId: string, context: PathContext[]): void {
    runImmediateTransaction(this.db, () => {
      const tracked = this.db.prepare(`SELECT 1 FROM projects WHERE id=? AND status='tracked'`).get(projectId);
      const dirty = (
        tracked
          ? this.db
              .prepare(
                `SELECT s.id,s.changed_files_json,s.changed_files_confirmed,s.voided_at,s.completed_at FROM related_work_dirty d CROSS JOIN ${throughIndex("idx_sessions_id_project", "s")} ON s.id=d.session_id AND s.project_id=d.project_id WHERE d.project_id=?`,
              )
              .all(projectId)
          : []
      ) as Array<{
        id: string;
        changed_files_json: string;
        changed_files_confirmed: number;
        voided_at: string | null;
        completed_at: string;
      }>;
      const ids = JSON.stringify(dirty.map((row) => row.id));
      this.db.prepare(`DELETE FROM related_work_paths WHERE doc_id IN (SELECT value FROM json_each(?))`).run(ids);
      const insert = this.db.prepare(
        `INSERT INTO related_work_paths (doc_id,project_id,path,doc_date,path_count) VALUES (?,?,?,?,?)`,
      );
      for (const row of dirty) {
        const raw = parseChangedFiles(row.changed_files_json);
        if (row.voided_at || !row.changed_files_confirmed || raw.length > 20) continue;
        const files = paths(row.changed_files_json, context);
        for (const path of files) insert.run(row.id, projectId, path, row.completed_at, files.size);
      }
      this.db.prepare(`DELETE FROM related_work_dirty WHERE session_id IN (SELECT value FROM json_each(?))`).run(ids);
    });
  }
}
