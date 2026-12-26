/**
 * The readable Sessions of a project in the order of their completion, for the state of its Knowledge pages (#659). A walk
 * over the pages of a project asks for the same Sessions page after page, so they are read once per data revision and
 * shared (a shared scan): with N Sessions, P pages and J Sessions some page has to judge, a walk costs
 * O(N + J's files + Σ(rank of a page)) and not P reads of the project. The entries come from the index alone; the files
 * of a Session are read and parsed when a page first asks for them.
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "../database-schema.js";
import { NOT_IN_PROGRESS, sessionFiles, type PagePoint, type SessionFileColumns } from "../knowledge-page-progress.js";
import { byIdList, idListJson } from "../query/single-candidate.js";
import { currentDataRevision } from "../session-receipt.js";
import { compareSqlText } from "../sql-text-order.js";

/** F(s) of a Session: undefined is unknown. */
export type SessionFiles = ReadonlySet<string> | undefined;

export interface ReadableSession {
  readonly id: string;
  readonly completed_at: string;
  readonly receipt_revision: number;
}

export class ReadableSessions {
  /** The last project asked for, per connection: every write of a fact moves the data revision, so it is never old. */
  private static readonly last = new WeakMap<DatabaseSync, ReadableSessions>();

  private readonly files = new Map<string, SessionFiles>();

  private constructor(
    private readonly db: DatabaseSync,
    private readonly projectId: string,
    private readonly revision: number,
    private readonly sessions: readonly ReadableSession[],
  ) {}

  public static of(db: DatabaseSync, projectId: string): ReadableSessions {
    const revision = currentDataRevision(db);
    const held = this.last.get(db);
    if (held?.projectId === projectId && held.revision === revision) return held;
    const sessions = db
      .prepare(
        `SELECT id, completed_at, receipt_revision FROM ${throughIndex("idx_sessions_readable", "sessions")}
         WHERE project_id = ? AND voided_at IS NULL AND ${NOT_IN_PROGRESS} ORDER BY completed_at, id`,
      )
      .all(projectId) as unknown as ReadableSession[];
    const read = new ReadableSessions(db, projectId, revision, sessions);
    this.last.set(db, read);
    return read;
  }

  /** Those at or before a position, oldest first; one without an id covers its whole instant. Binary search. */
  public through({ completedAt, id }: PagePoint): readonly ReadableSession[] {
    let low = 0;
    let high = this.sessions.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const session = this.sessions[middle]!;
      const order =
        compareSqlText(session.completed_at, completedAt) || (id === undefined ? 0 : compareSqlText(session.id, id));
      if (order <= 0) low = middle + 1;
      else high = middle;
    }
    return this.sessions.slice(0, low);
  }

  /** The files of `sessions`, those not asked for before in one read by primary key. */
  public filesOf(sessions: readonly ReadableSession[]): ReadonlyMap<string, SessionFiles> {
    const missing = sessions.filter(({ id }) => !this.files.has(id)).map(({ id }) => id);
    if (missing.length > 0) {
      const rows = this.db
        .prepare(
          `SELECT s.id, s.changed_files_json, s.changed_files_confirmed
           FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ?`,
        )
        .all(idListJson(missing), this.projectId) as unknown as SessionFileColumns[];
      for (const row of rows) this.files.set(row.id, sessionFiles(row));
    }
    return this.files;
  }
}
