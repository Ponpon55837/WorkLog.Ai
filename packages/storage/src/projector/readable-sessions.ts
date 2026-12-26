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
import { readsCommittedFacts } from "./projector.js";

/** The files read at a time: about 10 ms of a slice's 50. */
const FILES_AT_ONCE = 2_000;

/** F(s) of a Session: undefined is unknown. */
export type SessionFiles = ReadonlySet<string> | undefined;

export interface ReadableSession {
  readonly id: string;
  readonly completed_at: string;
  readonly receipt_revision: number;
}

export class ReadableSessions {
  /**
   * The last project asked for in a slice, per connection. Every write of a fact moves the data revision and a slice
   * reads committed facts only, so what it held at a revision is never old.
   */
  private static readonly last = new WeakMap<DatabaseSync, ReadableSessions>();

  /** The projects whose files were being read in parts when a newer revision took what was read. */
  private static readonly interrupted = new WeakMap<DatabaseSync, Set<string>>();

  private readonly files = new Map<string, SessionFiles>();
  private partlyRead = false;

  private constructor(
    private readonly db: DatabaseSync,
    private readonly projectId: string,
    private readonly sessions: readonly ReadableSession[],
    private readonly read: {
      readonly revision: number;
      /** Whether the files may be read in parts, one per call. */
      readonly inParts: boolean;
    },
  ) {}

  public static of(db: DatabaseSync, projectId: string): ReadableSessions {
    const shared = readsCommittedFacts(db);
    const revision = currentDataRevision(db);
    const held = shared ? this.last.get(db) : undefined;
    if (held?.projectId === projectId && held.read.revision === revision) return held;
    const sessions = db
      .prepare(
        `SELECT id, completed_at, receipt_revision FROM ${throughIndex("idx_sessions_readable", "sessions")}
         WHERE project_id = ? AND voided_at IS NULL AND ${NOT_IN_PROGRESS} ORDER BY completed_at, id`,
      )
      .all(projectId) as unknown as ReadableSession[];
    // Read in parts once only: where writes come between the slices, the next attempt reads all, so a walk always ends.
    const again = this.interruptedOf(db);
    if (held?.partlyRead) again.add(held.projectId);
    const inParts = shared && !again.delete(projectId);
    const fresh = new ReadableSessions(db, projectId, sessions, { revision, inParts });
    if (shared) this.last.set(db, fresh);
    return fresh;
  }

  /** At the end of a walk: what its pages shared is not kept in memory for the life of the process. */
  public static release(db: DatabaseSync): void {
    this.last.delete(db);
  }

  private static interruptedOf(db: DatabaseSync): Set<string> {
    let projects = this.interrupted.get(db);
    if (!projects) this.interrupted.set(db, (projects = new Set()));
    return projects;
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

  /**
   * The files of `sessions`, those not asked for before in one read by primary key; undefined when a part of them was
   * read and there are more.
   */
  public filesOf(sessions: readonly ReadableSession[]): ReadonlyMap<string, SessionFiles> | undefined {
    const missing = sessions.filter(({ id }) => !this.files.has(id)).map(({ id }) => id);
    const part = this.read.inParts ? missing.slice(0, FILES_AT_ONCE) : missing;
    if (part.length > 0) {
      const rows = this.db
        .prepare(
          `SELECT s.id, s.changed_files_json, s.changed_files_confirmed
           FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ?`,
        )
        .all(idListJson(part), this.projectId) as unknown as SessionFileColumns[];
      for (const row of rows) this.files.set(row.id, sessionFiles(row));
    }
    this.partlyRead = part.length < missing.length;
    return this.partlyRead ? undefined : this.files;
  }
}
