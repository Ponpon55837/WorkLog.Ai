/**
 * The readable Sessions of a project in the order of their completion, for the state of its Knowledge pages (#659). A walk
 * over the pages of a project, or a list of them read while the kept state is behind, asks for the same Sessions page
 * after page, so they are read once and shared (a shared scan): with N Sessions, P pages and J Sessions some page has to
 * judge, the pages cost O(N + P log N + J's files + (what each page judges) log N) and not P reads of the project. The
 * entries come from the index alone; the files of a Session are read and parsed when a page first asks for them.
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "../database-schema.js";
import { NOT_IN_PROGRESS, sessionFiles, type PagePoint, type SessionFileColumns } from "../knowledge-page-progress.js";
import { rebound } from "../prepared-statements.js";
import { byIdList, idListJson } from "../query/single-candidate.js";
import { currentDataRevision } from "../session-receipt.js";
import { compareSqlText } from "../sql-text-order.js";
import { readSnapshot } from "../sqlite-transaction.js";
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

/**
 * The largest revision of each range of `sessions`, as a tree over their positions: node 1 is the root, 2i and 2i + 1 the
 * halves of node i, and the last `size` nodes the Sessions. O(N) once.
 */
function revisionTree(sessions: readonly ReadableSession[]): { readonly size: number; readonly max: Float64Array } {
  const size = 2 ** Math.ceil(Math.log2(Math.max(sessions.length, 1)));
  const max = new Float64Array(2 * size).fill(-Infinity);
  sessions.forEach((session, index) => (max[size + index] = session.receipt_revision));
  for (let node = size - 1; node > 0; node -= 1) max[node] = Math.max(max[2 * node]!, max[2 * node + 1]!);
  return { size, max };
}

export class ReadableSessions {
  /**
   * The last project asked for in a slice, per connection. Every write of a fact moves the data revision and a slice
   * reads committed facts only, so what it held at a revision is never old.
   */
  private static readonly last = new WeakMap<DatabaseSync, ReadableSessions>();

  /** The projects asked for under a read snapshot; they go with it. */
  private static readonly bySnapshot = new WeakMap<object, Map<string, ReadableSessions>>();

  /** The projects whose files were being read in parts when a newer revision took what was read. */
  private static readonly interrupted = new WeakMap<DatabaseSync, Set<string>>();

  private readonly sessions: readonly ReadableSession[];
  private readonly files = new Map<string, SessionFiles>();
  private readonly revisions: ReturnType<typeof revisionTree>;
  private partlyRead = false;

  private constructor(
    private readonly db: DatabaseSync,
    private readonly projectId: string,
    private readonly revision: number,
    /** Whether the files may be read in parts, one per call. */
    private readonly inParts: boolean,
  ) {
    this.sessions = db
      .prepare(
        `SELECT id, completed_at, receipt_revision FROM ${throughIndex("idx_sessions_readable", "sessions")}
         WHERE project_id = ${rebound()} AND voided_at IS NULL AND ${NOT_IN_PROGRESS} ORDER BY completed_at, id`,
      )
      .all(projectId) as unknown as ReadableSession[];
    this.revisions = revisionTree(this.sessions);
  }

  /** Shared by the pages of one read snapshot, or of the slices at one revision; elsewhere the facts may still change. */
  public static of(db: DatabaseSync, projectId: string): ReadableSessions {
    const snapshot = readSnapshot(db);
    if (snapshot) return this.inSnapshot(snapshot, db, projectId);
    const revision = currentDataRevision(db);
    return readsCommittedFacts(db)
      ? this.inSlice(db, projectId, revision)
      : new ReadableSessions(db, projectId, revision, false);
  }

  /** At the end of a walk: what its pages shared is not kept in memory for the life of the process. */
  public static release(db: DatabaseSync): void {
    this.last.delete(db);
  }

  private static inSnapshot(snapshot: object, db: DatabaseSync, projectId: string): ReadableSessions {
    let projects = this.bySnapshot.get(snapshot);
    if (!projects) this.bySnapshot.set(snapshot, (projects = new Map()));
    let held = projects.get(projectId);
    if (!held) projects.set(projectId, (held = new ReadableSessions(db, projectId, currentDataRevision(db), false)));
    return held;
  }

  private static inSlice(db: DatabaseSync, projectId: string, revision: number): ReadableSessions {
    const held = this.last.get(db);
    if (held?.projectId === projectId && held.revision === revision) return held;
    // Read in parts once only: where writes come between the slices, the next attempt reads all, so a walk always ends.
    const again = this.interruptedOf(db);
    if (held?.partlyRead) again.add(held.projectId);
    const fresh = new ReadableSessions(db, projectId, revision, !again.delete(projectId));
    this.last.set(db, fresh);
    return fresh;
  }

  private static interruptedOf(db: DatabaseSync): Set<string> {
    let projects = this.interrupted.get(db);
    if (!projects) this.interrupted.set(db, (projects = new Set()));
    return projects;
  }

  /** How many are at or before a position; one without an id covers its whole instant. Binary search. */
  public rank({ completedAt, id }: PagePoint): number {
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
    return low;
  }

  /**
   * Those among the first `rank` whose receipt revision is above `revision`, oldest first: the ranges whose largest
   * revision is not above it are passed over (a priority search over a range-maximum tree). O((found + 1) log N).
   */
  public receivedAfter(revision: number, rank: number): ReadableSession[] {
    const { size, max } = this.revisions;
    const found: ReadableSession[] = [];
    const search = (node: number, start: number, length: number): void => {
      if (start >= rank || max[node]! <= revision) return;
      if (node >= size) found.push(this.sessions[start]!);
      else {
        search(2 * node, start, length / 2);
        search(2 * node + 1, start + length / 2, length / 2);
      }
    };
    search(1, 0, size);
    return found;
  }

  /**
   * The files of `sessions`, those not asked for before in one read by primary key; undefined when a part of them was
   * read and there are more.
   */
  public filesOf(sessions: readonly ReadableSession[]): ReadonlyMap<string, SessionFiles> | undefined {
    const missing = sessions.filter(({ id }) => !this.files.has(id)).map(({ id }) => id);
    const part = this.inParts ? missing.slice(0, FILES_AT_ONCE) : missing;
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
