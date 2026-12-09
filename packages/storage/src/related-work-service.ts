import type { DatabaseSync } from "node:sqlite";
import type { RelatedWorkResult } from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import { parseChangedFiles } from "./session-record-codecs.js";
import { normalizePath, type PathContext } from "./search-text.js";
import { isDatabaseSchemaChangedError } from "./schema-write-gate.js";
import { runImmediateTransaction } from "./sqlite-transaction.js";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { LIVE_LINK_SQL } from "./query/validity.js";

type Source = {
  id: string;
  project_id: string;
  name: string;
  root_path: string;
  title: string;
  completed_at: string;
  changed_files_json: string;
  changed_files_confirmed: number;
};
type Ranked = { row: Source; shared: string[]; union: number };
const POSTING_LIMIT = 1000;

function compare(a: Ranked, b: Ranked): number {
  return (
    b.shared.length - a.shared.length ||
    b.shared.length * a.union - a.shared.length * b.union ||
    b.row.completed_at.localeCompare(a.row.completed_at) ||
    a.row.id.localeCompare(b.row.id)
  );
}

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
      coverage: { partial: false, postingLimit: POSTING_LIMIT, examined: 0 },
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
    this.syncPaths(source.project_id, context);
    const clauses = [...focus].map(
      // The posting list is the only table walked; each posting's Session is checked by its key in a lookup of its own,
      // which the planner statistics cannot reorder or put behind a Bloom filter (docs/architecture.md,
      // "資料庫沒有規劃器統計").
      () => `SELECT * FROM (SELECT sp.doc_id, ? AS hit_path FROM related_work_paths sp
      WHERE sp.project_id=? AND sp.path=? AND sp.doc_id<>?
        AND (SELECT s.voided_at IS NULL AND s.changed_files_confirmed=1 AND json_array_length(CASE WHEN json_valid(s.changed_files_json) AND json_type(s.changed_files_json)='array' THEN s.changed_files_json ELSE '[]' END) BETWEEN 1 AND 20
          FROM sessions s WHERE s.id=sp.doc_id AND s.project_id=?)
        AND NOT EXISTS (SELECT 1 FROM session_links l WHERE l.session_id=? AND l.related_session_id=sp.doc_id AND ${LIVE_LINK_SQL("l")})
        AND NOT EXISTS (SELECT 1 FROM session_links l WHERE l.related_session_id=? AND l.session_id=sp.doc_id AND ${LIVE_LINK_SQL("l")})
      ORDER BY sp.doc_date DESC, sp.doc_id LIMIT ?)`,
    );
    const values = [...focus].flatMap((p) => [
      p,
      source.project_id,
      p,
      sessionId,
      source.project_id,
      sessionId,
      sessionId,
      POSTING_LIMIT + 1,
    ]);
    const postings = this.db.prepare(clauses.join(" UNION ALL ")).all(...values) as Array<{
      doc_id: string;
      hit_path: string;
    }>;
    const counts = new Map<string, number>();
    const candidates = new Set<string>();
    let partial = false;
    for (const hit of postings) {
      const count = (counts.get(hit.hit_path) ?? 0) + 1;
      counts.set(hit.hit_path, count);
      if (count > POSTING_LIMIT) partial = true;
      else candidates.add(hit.doc_id);
    }
    const ids = [...candidates];
    const best: Ranked[] = [];
    for (let offset = 0; offset < ids.length; offset += 500) {
      const batch = ids.slice(offset, offset + 500);
      const rows = this.db
        .prepare(
          `SELECT s.id,s.title,s.completed_at,s.changed_files_json FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id=ids.value AND s.project_id=? AND s.voided_at IS NULL`,
        )
        .all(idListJson(batch), source.project_id) as Source[];
      for (const row of rows) {
        const candidate = paths(row.changed_files_json, context);
        const shared = [...focus].filter((p) => candidate.has(p)).sort();
        if (!shared.length) continue;
        const item = { row, shared, union: focus.size + candidate.size - shared.length };
        const position = best.findIndex((other) => compare(item, other) < 0);
        best.splice(position < 0 ? best.length : position, 0, item);
        if (best.length > 5) best.pop();
      }
    }
    return {
      ...result,
      state: "ready",
      reason: undefined,
      coverage: { partial, postingLimit: POSTING_LIMIT, examined: ids.length },
      items: best.map(({ row, shared }) => ({
        id: row.id,
        title: truncateText(row.title, 160),
        completedAt: row.completed_at,
        sharedCount: shared.length,
        sharedPaths: shared.slice(0, 3).map((p) => truncateText(p, 240)),
        pathsOmitted: Math.max(shared.length - 3, 0),
      })),
    };
  }
  private syncPaths(projectId: string, context: PathContext[]): void {
    if (!this.db.prepare(`SELECT 1 FROM related_work_dirty WHERE project_id=? LIMIT 1`).get(projectId)) return;
    try {
      this.rebuildPaths(projectId, context);
    } catch (error) {
      // A read must not fail because the write lock refuses this build: serve the postings already stored.
      if (!isDatabaseSchemaChangedError(error)) throw error;
    }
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
        `INSERT INTO related_work_paths (doc_id,project_id,path,doc_date) VALUES (?,?,?,?)`,
      );
      for (const row of dirty) {
        const raw = parseChangedFiles(row.changed_files_json);
        if (row.voided_at || !row.changed_files_confirmed || raw.length > 20) continue;
        for (const path of paths(row.changed_files_json, context))
          insert.run(row.id, projectId, path, row.completed_at);
      }
      this.db.prepare(`DELETE FROM related_work_dirty WHERE session_id IN (SELECT value FROM json_each(?))`).run(ids);
    });
  }
}
