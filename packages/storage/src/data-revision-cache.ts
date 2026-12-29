import type { DatabaseSync } from "node:sqlite";
import { prepared } from "./prepared-statements.js";
import { readSnapshot, undoneReadTransactions } from "./sqlite-transaction.js";

const MAX_CACHED_KEYS = 64;

const databaseIds = new WeakMap<DatabaseSync, string>();

/** The revision each read snapshot is of, asked for once: nothing read under it can change. */
const snapshotRevisions = new WeakMap<object, string | undefined>();

/**
 * @internal test-only. The statement that reads the identity. One source: `readConnectionDatabaseId` runs it, and the
 * cold check of the work baseline (`bench/lib/work-baseline.mjs`, `coldDifferences`; the bench imports it from the
 * build) and its tests look for it in the probe's totals by this text.
 */
export const CONNECTION_IDENTITY_SQL = "SELECT database_id AS databaseId FROM change_revisions LIMIT 1";

/**
 * The identity a cursor binds (`change_revisions.database_id`): a constant of the open connection (invariant I_id),
 * read at most once and kept by connection, in a transaction or not. A restore swaps the file only under the exclusive
 * name lock, which no connection holds against: every product connection keeps its shared name lock from before its
 * first read until it closes, so while a connection is open its identity cannot change, and the cache dies with the
 * connection object. Nothing a connection does after it is open writes `database_id` (the migrations write it before
 * the services exist, a restore writes it in its staging file, the measuring script's `seedDatabaseId` on a connection
 * of its own), so a value read inside a transaction is the committed one and a rollback cannot take it back. Call it
 * only on a connection whose database is initialized. The connection must never be reopened or have its database replaced
 * (`DatabaseSync.open()` after `close()`, or `deserialize()` at any time): the cached identity would then belong to the
 * previous file. It is filled only here, by the first read of the connection that needs the identity, whichever it is:
 * the check of a cursor, the write revision a Session carries (`sessionRevision`), a decision order. So a store that
 * only reads revisions (`readRevisionKey`, `getChangeToken`, which need `data_revision` fresh anyway) never fills it,
 * and opening a store reads it 0 times. For every product connection c, reads(c) = [some read of c needs it] ≤ 1.
 */
export function readConnectionDatabaseId(db: DatabaseSync): string {
  const cached = databaseIds.get(db);
  if (cached !== undefined) return cached;
  const row = db.prepare(CONNECTION_IDENTITY_SQL).get() as { databaseId?: string } | undefined;
  if (!row?.databaseId) throw new Error("The database has no identity.");
  databaseIds.set(db, row.databaseId);
  return row.databaseId;
}

/*
 * A cached value is never stale because the key joins `change_revisions.data_revision` (bumped by triggers in the
 * write's own transaction, shared by all processes), `database_id` and SQLite's `schema_version`, read in one
 * statement before the value is computed. A read snapshot (`readSnapshot`) has one revision from its first read to its
 * end, and it is of committed rows, so what is computed there is what that revision holds. In any other transaction, and
 * in a snapshot once its connection wrote, nothing is cached or served: a rollback plus another process's commit could
 * reuse a revision number for different data. Callers key by everything else the read depends on, such as the project id.
 */
export class DataRevisionCache<T> {
  private revisionKey: string | undefined;
  private readonly values = new Map<string, T>();

  public constructor(
    private readonly db: DatabaseSync,
    private readonly maxKeys = MAX_CACHED_KEYS,
  ) {}

  public get(key: string, compute: () => T, cacheable: (value: T) => boolean = () => true): T {
    const revisionKey = this.currentRevision();
    if (revisionKey === undefined) return this.unkept(key, compute);
    if (revisionKey !== this.revisionKey) {
      this.values.clear();
      this.revisionKey = revisionKey;
    }
    if (this.values.has(key)) {
      return this.values.get(key)!;
    }
    const value = compute();
    if (!cacheable(value)) return value;
    if (this.values.size >= this.maxKeys) this.values.clear();
    this.values.set(key, value);
    return value;
  }

  public getMany(
    keys: readonly string[],
    computeMissing: (missing: string[], revisionKey?: string) => { values: Map<string, T>; cacheable: boolean },
  ): Map<string, T> {
    if (keys.length === 0) return new Map();
    const revisionKey = this.currentRevision();
    if (revisionKey !== undefined && revisionKey !== this.revisionKey) {
      this.values.clear();
      this.revisionKey = revisionKey;
    }
    const result = new Map<string, T>();
    const missing: string[] = [];
    for (const key of keys) {
      if (revisionKey !== undefined && this.values.has(key)) result.set(key, this.values.get(key)!);
      else missing.push(key);
    }
    if (missing.length === 0) return result;
    const computed = computeMissing(missing, revisionKey);
    for (const [key, value] of computed.values) {
      result.set(key, value);
    }
    // A batch larger than the cap is not remembered at all, so the cache never holds more than maxKeys values.
    if (revisionKey !== undefined && computed.cacheable && computed.values.size <= this.maxKeys) {
      if (this.values.size + computed.values.size > this.maxKeys) this.values.clear();
      for (const [key, value] of computed.values) this.values.set(key, value);
    }
    return result;
  }

  /** What the values are keyed by, and `undefined` where none may be kept: in a transaction that is no read snapshot. */
  public currentRevision(): string | undefined {
    if (!this.db.isTransaction) return this.readRevisionKey();
    const snapshot = readSnapshot(this.db);
    if (!snapshot) return undefined;
    if (!snapshotRevisions.has(snapshot)) snapshotRevisions.set(snapshot, this.readRevisionKey());
    return snapshotRevisions.get(snapshot);
  }

  /** The value where none may be kept by revision. */
  protected unkept(_key: string, compute: () => T): T {
    return compute();
  }

  private readRevisionKey(): string | undefined {
    const row = prepared(
      this.db,
      `SELECT database_id AS databaseId, data_revision AS dataRevision,
                (SELECT schema_version FROM pragma_schema_version) AS schemaVersion
         FROM change_revisions WHERE singleton = 1`,
    ).get() as { databaseId?: string; dataRevision?: number; schemaVersion?: number } | undefined;
    if (!row?.databaseId) return undefined;
    return JSON.stringify([row.databaseId, row.dataRevision, row.schemaVersion, undoneReadTransactions(this.db)]);
  }
}
