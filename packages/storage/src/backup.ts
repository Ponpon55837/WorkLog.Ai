import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  type BigIntStats,
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  DatabaseBackup,
  DatabaseBackupCreated,
  DatabaseBackupDeleteResult,
  DatabaseBackupKind,
  DatabaseBackupList,
  DeleteProjectResult,
} from "@work-intelligence/core";
import {
  backupPrefix,
  isSafeDatabaseBackupFileName,
  parseDatabaseBackupFileName,
  type BackupNameKind,
  toLocalCalendarDate,
  renameSyncWithRetry,
} from "@work-intelligence/shared";
import {
  KEPT_SET_MARK,
  LEAVING_MARK,
  leftoversWithoutDatabase,
  isReservedName,
  SQLITE_SIDE_FILE_SUFFIXES,
  isStagingDirectoryName,
  stagingDirectoryInUse,
  stagingDirectoryNameFor,
} from "@work-intelligence/shared/database-path";
import { pathsReferToSameFile } from "@work-intelligence/shared/file-identity";
import { LanguageError, type LanguageText } from "@work-intelligence/shared/language-error";
import { type ChangeRevisions, readChangeRevisions } from "./change-revisions.js";
import { assertDatabaseSchemaVersion, openDatabaseConnection } from "./database-connection.js";
import { DATABASE_STOP } from "./database-error-text.js";
import { readDatabaseLineageId } from "./database-lineage.js";
import { assertWriteLock, type DatabaseName, databaseName, holdDatabaseName } from "./database-open.js";
import { addsNoViolation, countViolations, foreignKeyViolations } from "./foreign-key-violations.js";
import { projectRootMoves, remapPathPrefix } from "./project-path-remap.js";
import { clearFileRewriteDebt } from "./file-rewrite.js";
import { clearDerived, clearOwedDerived } from "./projector/derived-tables.js";
import { REASON_ZH } from "./result-reason-text.js";
import { currentKey, hashOpenFile, type RestoreExpectation, sourceKey } from "./restore-keys.js";
import { newVersionAuthor } from "./row-versions.js";
import { LATEST_SCHEMA_VERSION } from "./schema-migrations.js";
import { isDatabaseBusyError, isNotDatabaseError } from "./sqlite-errors.js";

export { isSafeDatabaseBackupFileName };
export const DEFAULT_BACKUP_KEEP = 3;
const DEFAULT_AUTOMATIC_BACKUP_KEEP = 3;
/** @internal test-only */
export const SESSION_DELETION_BACKUP_KEEP = 3;
/** @internal test-only */
export const MIGRATION_BACKUP_KEEP = 2;

/**
 * Rule G (#659 M-r1, a theorem from rule P and locks that exist; pruning takes none): a backup is in use from the moment
 * it takes its name (a pre-upgrade backup used again: from the moment it is found under the upgrade's lock) until the
 * write it was taken for has ended (no time at all for a backup no write follows). While a
 * backup is in use, no other backup of its group takes a name. So what any backup `b` ranks out (`D(b)`, fixed before
 * `b` took its name, rule P) holds no backup in use when it is removed. Each group keeps the rule by one of two
 * disciplines, and no group mixes them:
 * - Pending groups (before a project deletion, a Session deletion, an import, an upgrade): every backup is taken under
 *   its write's own write lock, shown to be one on that connection before the backup takes its name (rule W,
 *   `assertWriteLock` in `runImmediateTransactionWithBackup`; an upgrade's `assertWritable`, or the maintenance lock for
 *   one in exclusive locking mode), and prunes after that write committed. Write locks exclude each other, so the
 *   group's backups take their names one writer at a time, and one in use when `D(b)` goes took its name after `b`'s
 *   writer let the lock go: it is not in `D(b)`, whatever the names sort as.
 * - Standalone groups (manual, automatic, before maintenance, before a restore): a backup prunes as soon as it has its
 *   name. One that a write does follow is taken under a lock that keeps every other backup of this database from being
 *   made until that write ends: the backup before maintenance under the maintenance lock (exclusive, shown to be held:
 *   no other connection reads the file), and a restore's safety backup under the name lock's X (every connection that
 *   could back the database up needs its S). Manual and automatic backups are followed by nothing.
 * A group is a purpose: group(b) = kind(b), read from the file name, so only a newer backup made for the same purpose
 * pushes one out (#659). A new kind of backup does not compile until it is put in one of the two lists below; that a
 * standalone one followed by a write is under such a lock is not something the types can tell.
 * Splitting a group keeps every backup the old grouping kept: each group is ranked in the one order of
 * `listDatabaseBackups` and keeps its first K, and a backup's rank among a subset is at most its rank among the whole
 * (`rank_new(b) ≤ rank_old(b)`), so `D_new(b) ⊆ D_old(b)` for one backup; for a run of them this holds while no clock is
 * set back and no two run at once, and otherwise the new rule only keeps more.
 * The rule is about one database. A folder and file-name prefix shared by two databases hold two sets of each group:
 * a prune ranks and removes only its own database's (`holdStale`), so neither touches the other's (#700). A copy of a
 * database made outside the product (`cp`), or one made by restoring its backup elsewhere, has the same lineage, so with
 * the same name and folder the two share a set.
 */
type StandaloneBucket = "automatic" | "manual" | "maintenance" | "restore";
type PendingBucket = "deletion" | "session_deletion" | "import" | "migration";
type RetentionBucket = StandaloneBucket | PendingBucket;

/** How many backups a group keeps: the number the caller's setting of that name gives, or a fixed one. */
type GroupKeep = "keep" | "automaticKeep" | number;

const GROUP_KEEP: Record<RetentionBucket, GroupKeep> = {
  automatic: "automaticKeep",
  manual: "keep",
  maintenance: "keep",
  restore: "keep",
  deletion: "keep",
  session_deletion: SESSION_DELETION_BACKUP_KEEP,
  import: "automaticKeep",
  migration: MIGRATION_BACKUP_KEEP,
};

export interface BackupRetentionOptions {
  directory?: string;
  keep?: number;
  automaticKeep?: number;
}

export interface BackupWriteOptions extends BackupRetentionOptions {
  kind?: "automatic" | "manual";
  now?: Date;
  /**
   * A manual or automatic backup only: the schema version the connection being backed up reads. A copy of any other
   * version (another process upgraded the file) is refused with `DatabaseSchemaChangedError` before it takes a name, so
   * nothing in the folder changes. No write follows these backups, so the copy is the one thing there is to judge. A
   * backup taken before a write is judged by the write gate instead, under the write's own lock (`backupBeforeWrite`).
   */
  expectedSchemaVersion?: number;
}

/** A backup made for a restore carries the file it restores from, which that backup's prune never removes. */
interface BackupFileOptions extends Omit<BackupWriteOptions, "kind"> {
  spared?: string;
  /** A copy already made in the backup folder (`stageBackup`): it takes the name instead of a new one. */
  staged?: StagedSnapshot;
}

export function defaultBackupDirectory(databasePath: string): string {
  return join(dirname(databasePath), "backups");
}

function timestamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

type Equal<Left, Right> = (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

/** Compile-time only: the build fails if the file-name kinds, the core API kinds and the retention groups drift apart. */
const kindsAgree: Assert<Equal<BackupNameKind, DatabaseBackupKind>> = true;
void kindsAgree;
const everyKindIsAGroup: Assert<Equal<RetentionBucket, DatabaseBackupKind>> = true;
void everyKindIsAGroup;

/** The file at the database's name, links followed. A file system that gives no index (0) has no two names for a file. */
function liveFile(databasePath: string): { dev: bigint; ino: bigint } | undefined {
  try {
    const stats = statSync(databasePath, { bigint: true });
    return stats.ino === 0n ? undefined : stats;
  } catch {
    return undefined;
  }
}

/**
 * The backups in the folder, newest first. A backup's name can also name the live database (a hard link, or a database
 * path that is a link to a backup), and that is no backup: whoever opens and closes it drops this process's locks on
 * the database, whoever removes it removes the database (#676). Every caller that opens or removes a backup takes its
 * name from here, so it is told here, by stat, which opens nothing.
 */
export function listDatabaseBackups(
  databasePath: string,
  directory = defaultBackupDirectory(databasePath),
): DatabaseBackup[] {
  let directoryStats;
  try {
    directoryStats = lstatSync(directory);
  } catch {
    return [];
  }
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
    return [];
  }
  const live = liveFile(databasePath);
  return readdirSync(directory)
    .flatMap((fileName) => {
      const parsed = parseDatabaseBackupFileName(databasePath, fileName);
      if (!parsed) {
        return [];
      }
      let stats;
      try {
        stats = lstatSync(join(directory, fileName), { bigint: true });
      } catch {
        return [];
      }
      if (!stats.isFile() || stats.isSymbolicLink() || (live && stats.dev === live.dev && stats.ino === live.ino)) {
        return [];
      }
      const bytes = Number(stats.size);
      return [
        { backup: { kind: parsed.kind, fileName, createdAt: parsed.createdAt, bytes }, sequence: parsed.sequence },
      ];
    })
    .sort((left, right) =>
      left.backup.createdAt === right.backup.createdAt
        ? right.sequence - left.sequence
        : left.backup.createdAt < right.backup.createdAt
          ? 1
          : -1,
    )
    .map((entry) => entry.backup);
}

/** The backups and how many of each are kept: read from the folder alone, so it needs no connection to the database. */
export function databaseBackupList(databasePath: string, options: BackupRetentionOptions = {}): DatabaseBackupList {
  return {
    outcome: "database_backups",
    keep: options.keep ?? DEFAULT_BACKUP_KEEP,
    automaticKeep: options.automaticKeep ?? DEFAULT_AUTOMATIC_BACKUP_KEEP,
    backups: listDatabaseBackups(databasePath, options.directory ?? defaultBackupDirectory(databasePath)),
  };
}

function assertHealthy(path: string, label: string, expectedSchemaVersion?: number): void {
  const check = openDatabaseConnection(path, { readOnly: true });
  try {
    const result = check.prepare("PRAGMA quick_check").get() as { quick_check?: string } | undefined;
    if (result?.quick_check !== "ok") {
      throw new Error(`${label} failed its integrity check: ${result?.quick_check ?? "no result"}`);
    }
    if (expectedSchemaVersion !== undefined) assertDatabaseSchemaVersion(check, expectedSchemaVersion);
  } finally {
    check.close();
  }
}

function processIsAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    return code !== "ESRCH";
  }
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

const SNAPSHOT_TARGET_EXISTS_MESSAGE = "The snapshot target already exists.";
const MAX_SNAPSHOT_TARGET_ATTEMPTS = 5;

/** A publish found a file at its target name (`publishNoClobber`). @internal test-only outside this module. */
export class SnapshotTargetExistsError extends Error {
  public constructor(options?: ErrorOptions) {
    super(SNAPSHOT_TARGET_EXISTS_MESSAGE, options);
    this.name = "SnapshotTargetExistsError";
  }
}

/**
 * Gives `staging` the name `target` without ever replacing a file there: a hard link publishes the whole file at once
 * or fails with EEXIST (`SnapshotTargetExistsError`): link(2) on Linux and macOS, CreateHardLinkW on Windows (NTFS,
 * ReFS) all refuse an existing name. Node has no no-replace rename (its rename replaces on every platform, MoveFileEx
 * with REPLACE_EXISTING on Windows). Where the file system has no hard links (FAT, exFAT, some network shares), the
 * target is reserved as an empty file first and the staging file renamed over it, so for that moment an empty file is
 * visible under the target name.
 */
function publishNoClobber(staging: string, target: string): void {
  try {
    // linkSync atomically publishes without replacing a target created by another process.
    linkSync(staging, target);
    return;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "EEXIST") throw new SnapshotTargetExistsError({ cause: error });
  }

  // Reserve the destination exclusively before rename so unsupported hard links have a safe fallback.
  let reservation: number;
  try {
    reservation = openSync(target, "wx", 0o600);
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "EEXIST") throw new SnapshotTargetExistsError({ cause: error });
    throw error;
  }

  // The placeholder is closed before the rename, which on Windows does not replace an open file.
  let placeholder: BigIntStats;
  try {
    placeholder = fstatSync(reservation, { bigint: true });
  } finally {
    closeSync(reservation);
  }
  try {
    renameSyncWithRetry(staging, target);
  } catch (error) {
    try {
      removePlaceholder(target, placeholder);
    } catch {
      // Keep the publication error.
    }
    throw error;
  }
}

/**
 * Removes the empty file that reserved `path` while the name still names it. Its identity may have gone to another file
 * since it was closed, so the file must also still be empty: what a publish puts there never is.
 */
function removePlaceholder(path: string, placeholder: BigIntStats): void {
  const fd = openSync(path, "r");
  try {
    const { dev, ino, size } = fstatSync(fd, { bigint: true });
    const own = dev === placeholder.dev && ino === placeholder.ino && size === 0n;
    if (own && namesHeldFile(path, fd)) unlinkSync(path);
  } finally {
    closeSync(fd);
  }
}

/**
 * The one way a finished database file takes a database's name, never over anything already there; called only while
 * that name is held exclusively (X, `holdDatabaseName`), so no product process can put a file there in between. True
 * when it took the name; false when something is there. A hard link takes the name whole or fails with EEXIST; where the
 * volume has no hard links (FAT, exFAT, some network shares) the holder looks once more and renames. No empty
 * placeholder is ever at the name (a reader would open it and initialize a database in it, which the rename then
 * replaces): under X it would guard against nobody in the product, and a program outside it (rule U1-A) is the one case
 * the look and the rename leave open on such a volume. One `link`, or one `rename`: interrupted, the file is either at
 * the name or still in its staging directory, which the next creation or restore removes.
 */
export function publishDatabaseFile(file: string, databasePath: string): boolean {
  if (pathExists(databasePath)) return false;
  try {
    linkSync(file, databasePath);
    return true;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "EEXIST") return false;
  }
  if (pathExists(databasePath)) return false;
  renameSyncWithRetry(file, databasePath);
  return true;
}

/**
 * Removes a database from its name, its file first and then its side files, holding the name (X) so no creation or
 * restore can put another database there in between and lose that one's WAL (rule M). Waits for nothing: false when the
 * name is held (in use, or a restore or creation is at work) or `isTheOne`, looked at under the hold, says the file
 * there is not the one meant; the caller then leaves it for its next try, as it does when a removal fails.
 */
export function removeDatabaseFiles(databasePath: string, isTheOne: () => boolean): boolean {
  const removed = holdDatabaseName(databaseName(databasePath), 0, (name) => {
    if (!isTheOne()) return false;
    rmSync(name, { force: true });
    for (const suffix of SQLITE_SIDE_FILE_SUFFIXES) rmSync(`${name}${suffix}`, { force: true });
    return true;
  });
  return removed?.done ?? false;
}

/**
 * A private staging directory's name in the folder a file is published to; `cleanupOrphanedStagingDirectories` reads it.
 * The id is drawn from `randomBytes`, not `randomUUID`: a name is not a record's id, and taking one from the sequence
 * the work bench seeds (`seedRandomUuids`) would shift every id after it.
 */
export function stagingDirectoryName(): string {
  return stagingDirectoryNameFor(randomBytes(16).toString("hex"));
}

/** Removes the staging directories (`stagingDirectoryName`) in `directory` whose process is gone. */
export function cleanupOrphanedStagingDirectories(
  directory: string,
  isProcessAlive: (processId: number) => boolean = processIsAlive,
): void {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!isStagingDirectoryName(entry.name) || stagingDirectoryInUse(entry.name, isProcessAlive)) continue;

    const stagingDirectory = join(directory, entry.name);
    try {
      const stats = lstatSync(stagingDirectory);
      if (!stats.isDirectory() || stats.isSymbolicLink()) continue;
      rmSync(stagingDirectory, { recursive: true, force: true });
    } catch {
      // A staging directory can disappear between listing it and checking its owner.
    }
  }
}

/** A finished copy without a name yet: O(size of the database) to make, O(1) to publish. */
export interface StagedSnapshot {
  readonly directory: string;
  readonly file: string;
  /** Read before the copy takes its name: once named, another backup's prune may remove it. */
  readonly bytes: number;
  /** The copy's own, so they say which state it holds whatever was written while it was made. */
  readonly revisions: ChangeRevisions;
  /** The backup folder was made for this copy: it goes with one that takes no name. */
  readonly madeFolder?: boolean;
}

/**
 * A verified copy of `db` in a private staging directory in `targetDirectory` (the same disk, so it can be published by
 * a link or a rename): VACUUM INTO gives a consistent copy even while other connections write through WAL. Words of deleted
 * records that the source has yet to merge away do not go into it. The caller publishes it and removes the directory.
 */
function stageSnapshot(
  db: DatabaseSync,
  targetDirectory: string,
  verifySnapshot: (path: string, label: string) => void,
): StagedSnapshot {
  cleanupOrphanedStagingDirectories(targetDirectory);
  const directory = join(targetDirectory, stagingDirectoryName());
  mkdirSync(directory, { mode: 0o700 });
  const file = join(directory, "snapshot.sqlite");
  try {
    db.prepare("VACUUM INTO ?").run(file);
    // The private staging directory protects the file while it is created; chmod it before publication.
    chmodSync(file, 0o600);
    const copy = openDatabaseConnection(file);
    let revisions: ChangeRevisions;
    try {
      clearOwedDerived(copy);
      // VACUUM INTO writes no freed page, so the copy owes no rewrite.
      clearFileRewriteDebt(copy);
      revisions = readChangeRevisions(copy);
    } finally {
      copy.close();
    }
    verifySnapshot(file, "The snapshot");
    return { directory, file, bytes: statSync(file).size, revisions };
  } catch (error) {
    removeStaging(directory);
    throw error;
  }
}

function removeStaging(directory: string): void {
  try {
    rmSync(directory, { recursive: true, force: true });
  } catch {
    // An orphaned staging directory is not a valid backup or database name, so it is harmless.
  }
}

/** Lets go of a staged copy whether it took a name or not; again does nothing. */
export function discardStaged({ directory, madeFolder }: StagedSnapshot): void {
  removeStaging(directory);
  if (!madeFolder) return;
  try {
    rmdirSync(dirname(directory));
  } catch {
    // Not empty: a backup is in it.
  }
}

/**
 * Gives a staged copy a name and removes its staging directory. With `retarget`, a target taken by another process is
 * replaced by the next name and the same verified copy is published again; returns the path.
 */
function publishSnapshot(staged: StagedSnapshot, target: string, retarget?: () => string): string {
  let published = target;
  try {
    for (let attempt = 1; ; attempt += 1) {
      try {
        // Prefer a hard link; an exclusive target reservation makes the rename fallback no-clobber.
        publishNoClobber(staged.file, published);
        return published;
      } catch (error) {
        if (!(error instanceof SnapshotTargetExistsError)) throw error;
        if (!retarget || attempt >= MAX_SNAPSHOT_TARGET_ATTEMPTS) throw error;
        published = retarget();
      }
    }
  } finally {
    removeStaging(staged.directory);
  }
}

/**
 * @internal test-only
 * A snapshot at a name the product makes for it (the API's export in its private transfer folder), which no product
 * process opens as a database.
 */
export function writeSnapshot(
  db: DatabaseSync,
  target: string,
  verifySnapshot: (path: string, label: string) => void = assertHealthy,
  retarget?: () => string,
): string {
  if (!retarget && pathExists(target)) throw new SnapshotTargetExistsError();
  return publishSnapshot(stageSnapshot(db, dirname(target), verifySnapshot), target, retarget);
}

/**
 * @internal test-only
 * A database copy was not published at its target: the name is held, is reserved, or has a set left at it.
 */
export class SnapshotTargetRefusedError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "SnapshotTargetRefusedError";
  }
}

/**
 * Called under the name's lock with the finished file, still in its staging directory, right before it is published: what
 * is read there is the file about to take `name`, whatever takes that name later (#666). Must not throw.
 */
export type PublishingFile = (file: string, name: string) => void;

/** Nothing at the name, side files and a set left by a restore included; asked while the name is held. */
function assertNameFree(held: string): void {
  if (pathExists(held)) throw new SnapshotTargetExistsError();
  if (leftoversWithoutDatabase(held)) {
    throw new SnapshotTargetRefusedError(
      `Files of an unfinished restore or a database's side files are at "${basename(held)}"; nothing was written there. Restore that database first, or choose another name.`,
    );
  }
}

/**
 * A copy of `db` at a path the user names (`db:export <path>`, the App's copy to a local disk), which is a name a
 * database can be opened or restored at, so it is published as a database name is (#659 M-r2, decision D1): the copy
 * is made and verified outside the lock; then, holding the name (X on `lock(T(target))`, no wait), nothing is there,
 * no set is left there (a restore interrupted at it, side files), and `publishDatabaseFile` puts it there whole, never
 * over a file. A reserved name is refused before anything is made, so no lock file appears beside it. Returns the name
 * it took, `T(target)`.
 */
export function writeDatabaseCopy(
  db: DatabaseSync,
  target: string,
  verifySnapshot: (path: string, label: string) => void = assertHealthy,
  publishing?: PublishingFile,
): string {
  const name = databaseName(target);
  if (isReservedName(name)) {
    throw new SnapshotTargetRefusedError(
      `"${basename(name)}" is a name kept for the files beside a database (a lock, side file or kept set); choose another name.`,
    );
  }
  if (pathExists(name)) throw new SnapshotTargetExistsError();
  const staged = stageSnapshot(db, dirname(name), verifySnapshot);
  try {
    const published = holdDatabaseName(name, 0, (held) => {
      assertNameFree(held);
      publishing?.(staged.file, held);
      if (!publishDatabaseFile(staged.file, held)) throw new SnapshotTargetExistsError();
      return held;
    });
    if (!published) {
      throw new SnapshotTargetRefusedError(
        `"${basename(name)}" is in use, or a restore or creation of a database there is in progress; nothing was written there.`,
      );
    }
    return published.done;
  } finally {
    removeStaging(staged.directory);
  }
}

export interface ExportOptions {
  /** False for a staging copy read once and removed: SQLite then skips the fsyncs that are most of `VACUUM INTO`. */
  readonly durable?: boolean;
  /**
   * True for a target in a folder of the product's own that only it reads (the API's transfer folder): a snapshot name
   * (`writeSnapshot`), not a database name, so no lock file beside it. Otherwise the path is the user's and the copy
   * takes it as a database name (`writeDatabaseCopy`).
   */
  readonly privateTarget?: boolean;
}

function withoutSync<T>(db: DatabaseSync, run: () => T): T {
  const level = (db.prepare("PRAGMA synchronous").get() as { synchronous?: unknown } | undefined)?.synchronous;
  // 0-3 (OFF, NORMAL, FULL, EXTRA) are the only levels SQLite reports; anything else is restored as its default, FULL.
  const previous = typeof level === "number" && Number.isInteger(level) && level >= 0 && level <= 3 ? level : 2;
  db.exec("PRAGMA synchronous = OFF");
  try {
    return run();
  } finally {
    db.exec(`PRAGMA synchronous = ${previous}`);
  }
}

export function exportDatabase(db: DatabaseSync, target: string, options: ExportOptions = {}): { bytes: number } {
  const write = (): string => (options.privateTarget ? writeSnapshot(db, target) : writeDatabaseCopy(db, target));
  const published = options.durable === false ? withoutSync(db, write) : write();
  return { bytes: statSync(published).size };
}

/**
 * A backup ranked out of its group's kept count, held open from that moment until it is removed (#659 M-r1, rule I).
 * While a file is open the file system does not give its identity, `(dev, ino)` (the volume and file index on Windows),
 * to another file, so a name that still yields the same identity names the same file. A name alone does not: the same
 * second's next backup takes the freed name of one deleted meanwhile, and on ext4 even its inode number.
 */
interface HeldBackup {
  readonly path: string;
  readonly fd: number;
}

interface WrittenBackup<Bucket extends RetentionBucket = RetentionBucket> {
  readonly bucket: Bucket;
  readonly directory: string;
  readonly target: string;
  readonly keep: number;
  readonly automaticKeep: number;
  readonly bytes: number;
  /** `D(b)`: what this backup ranks out of its group, held until it is removed or let go (`removeHeld`, `letGo`). */
  readonly doomed: HeldBackup[];
}

/** Whether `path` still names the file `fd` holds: equal `(dev, ino)`, read as bigints so no index is rounded. */
function namesHeldFile(path: string, fd: number): boolean {
  let named;
  try {
    named = lstatSync(path, { bigint: true });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "ENOENT") return false;
    throw error;
  }
  const held = fstatSync(fd, { bigint: true });
  return named.dev === held.dev && named.ino === held.ino;
}

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");

/**
 * The header of a single-file database: the magic string, and 1 (rollback journal) as the write and read versions at
 * bytes 18 and 19. Every backup is a `VACUUM INTO` copy and has it; a copy of a database file in WAL mode does not, and
 * opening one would make -wal and -shm beside it.
 */
function isSingleFileDatabase(fd: number): boolean {
  const header = Buffer.alloc(20);
  return (
    readSync(fd, header, 0, header.length, 0) === header.length &&
    header.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER) &&
    header[18] === 1 &&
    header[19] === 1
  );
}

/**
 * The backup at `path`, held open, when it is shown to be a backup of the database of `lineage`; else `undefined` with
 * nothing held. own(b, P) ⟺ b is a single-file database ∧ lineage(b) = lineage(P) ∧ the name of b still names the file
 * that was opened before those reads (`namesHeldFile`), so what was judged is what is held. Any failure is "not its own":
 * a file that cannot be judged is never removed.
 */
function holdOwnBackup(path: string, lineage: string): number | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    if (isSingleFileDatabase(fd)) {
      const reader = openDatabaseConnection(path, { readOnly: true });
      let found: string | null;
      try {
        found = readDatabaseLineageId(reader);
      } finally {
        reader.close();
      }
      if (found === lineage && namesHeldFile(path, fd)) return fd;
    }
  } catch {
    // Unreadable, gone or damaged: not shown to be its own.
  }
  if (fd !== undefined) closeSync(fd);
  return undefined;
}

function isOwnBackup(path: string, lineage: string): boolean {
  const fd = holdOwnBackup(path, lineage);
  if (fd !== undefined) closeSync(fd);
  return fd !== undefined;
}

/** lineage(P), ⊥ when it cannot be read: a prune then removes nothing, and the backup is still made. */
export function lineageOf(db: DatabaseSync): string | null {
  try {
    return readDatabaseLineageId(db);
  } catch {
    return null;
  }
}

/**
 * Opens what `bucket` ranks out: the database's own backups of it past the newest `room` of them, in the folder as it is
 * before the caller publishes its own (rules P and I), so a backup that takes its name after this one is never among
 * them. With own(b, P) (`holdOwnBackup`) and the order `listDatabaseBackups` already gives (newest first):
 * removable(b) ⟺ b ∈ Own(P, bucket) ∧ rank(b) > room. A backup that is not the database's own is neither removed nor
 * counted, and with lineage ⊥ nothing is: the file name never decides alone (#700). `spared`, a restore's source, takes
 * its place in the rank and is never removed, told by (dev, ino) so that no other spelling of its path misses. One listing of m entries and one
 * sort of the b backups of the group, O(m + b log b); no file is opened while b ≤ room, else each of the b is, a header
 * read and two queries each. One that cannot be opened now is ranked again by the group's next prune.
 */
function holdStale(
  databasePath: string,
  directory: string,
  bucket: RetentionBucket,
  room: number,
  lineage: string | null,
  spared?: string,
  /** The group's backup this attempt uses again: it has one of the kept places already and is not ranked itself. */
  reused?: string,
): HeldBackup[] {
  if (lineage === null) return [];
  const group = listDatabaseBackups(databasePath, directory).filter(
    (backup) => backup.kind === bucket && backup.fileName !== reused,
  );
  if (group.length <= room) return [];
  const source = spared === undefined ? undefined : statSync(spared, { bigint: true, throwIfNoEntry: false });
  const isSource = (fd: number): boolean => {
    const file = fstatSync(fd, { bigint: true });
    return source !== undefined && file.dev === source.dev && file.ino === source.ino;
  };
  const held: HeldBackup[] = [];
  let own = 0;
  for (const { fileName } of group) {
    const path = join(directory, fileName);
    const fd = holdOwnBackup(path, lineage);
    if (fd === undefined) continue;
    own += 1;
    if (own <= room || isSource(fd)) closeSync(fd);
    else held.push({ path, fd });
  }
  return held;
}

/**
 * Removes each held backup whose name still names it, and closes it. A name another backup took meanwhile is left to
 * that backup; one already gone is skipped. One that cannot be removed (the file is open in another program on
 * Windows, the folder refuses) stays where it is: the group's next prune lists the folder again and ranks it out again.
 * So a prune never fails a backup that has its name, and after one with no other backup of its group made meanwhile the
 * group holds at most K + f backups, f the files this prune could not remove.
 */
function removeHeld(held: HeldBackup[]): void {
  for (let next = held.shift(); next; next = held.shift()) {
    try {
      if (namesHeldFile(next.path, next.fd)) unlinkSync(next.path);
    } catch {
      // Left for the group's next prune.
    } finally {
      closeSync(next.fd);
    }
  }
}

/** Closes what is still held without removing it; called again it does nothing. */
function letGo(held: HeldBackup[]): void {
  for (let next = held.shift(); next; next = held.shift()) closeSync(next.fd);
}

/**
 * The copy of `db` a backup is made of, in the backup folder and without a name: it is no backup yet, ranks nothing out
 * and is in no group (rule G). The copy itself is what is judged, not the live file a moment before it was taken.
 */
export function stageBackup(
  db: DatabaseSync,
  databasePath: string,
  options: BackupRetentionOptions,
  expectedSchemaVersion?: number,
): StagedSnapshot {
  const directory = options.directory ?? defaultBackupDirectory(databasePath);
  const madeFolder = mkdirSync(directory, { recursive: true, mode: 0o700 }) !== undefined;
  const staged = stageSnapshot(db, directory, (path, label) => assertHealthy(path, label, expectedSchemaVersion));
  return { ...staged, madeFolder };
}

function writeBackupFile<Bucket extends RetentionBucket>(
  db: DatabaseSync,
  databasePath: string,
  options: BackupFileOptions,
  filePrefix: string,
  bucket: Bucket,
  /** Only a manual or automatic backup passes it (`BackupWriteOptions.expectedSchemaVersion`). */
  expectedSchemaVersion?: number,
): WrittenBackup<Bucket> {
  const directory = options.directory ?? defaultBackupDirectory(databasePath);
  const keep = Math.max(1, Math.trunc(options.keep ?? DEFAULT_BACKUP_KEEP));
  const automaticKeep = Math.max(1, Math.trunc(options.automaticKeep ?? DEFAULT_AUTOMATIC_BACKUP_KEEP));
  const setting: GroupKeep = GROUP_KEEP[bucket];
  const groupKeep = typeof setting === "number" ? setting : { keep, automaticKeep }[setting];
  const staged = options.staged ?? stageBackup(db, databasePath, options, expectedSchemaVersion);

  const base = `${backupPrefix(databasePath)}${filePrefix}${timestamp(options.now ?? new Date())}`;
  // Past the highest copy of this second, not the first free name: a freed lower number would sort oldest and be pruned.
  const nextTarget = (): string => {
    let sequence = 1;
    for (const name of readdirSync(directory)) {
      const match = name.startsWith(base) ? /^(?:-(\d+))?\.sqlite$/.exec(name.slice(base.length)) : null;
      if (match) {
        sequence = Math.max(sequence, Number(match[1] ?? 1) + 1);
      }
    }
    return join(directory, sequence === 1 ? `${base}.sqlite` : `${base}-${sequence}.sqlite`);
  };
  // The new backup takes one of the kept places; the newest groupKeep − 1 of the others keep the rest, whatever its name
  // sorts as (a clock set back), so it is not ranked itself.
  let doomed: HeldBackup[] = [];
  try {
    doomed = holdStale(databasePath, directory, bucket, groupKeep - 1, lineageOf(db), options.spared);
    const target = publishSnapshot(staged, nextTarget(), nextTarget);
    return { bucket, directory, target, keep, automaticKeep, bytes: staged.bytes, doomed };
  } catch (error) {
    letGo(doomed);
    discardStaged(staged);
    throw error;
  }
}

/**
 * A backup that has its name is made, whatever its prune could remove: removes what `written` ranked out (`removeHeld`)
 * and answers with the folder as it then is. No lock is taken: nothing ranked out is in use (rule G, `RetentionBucket`).
 * A pre-write or pre-migration backup comes here only after its write committed.
 */
function settle(databasePath: string, written: WrittenBackup): DatabaseBackupCreated {
  removeHeld(written.doomed);
  return createdResult(databasePath, written);
}

function createdResult(databasePath: string, written: WrittenBackup): DatabaseBackupCreated {
  const { bucket, directory, target, keep, automaticKeep, bytes } = written;
  const fileName = basename(target);
  const kept = listDatabaseBackups(databasePath, directory);
  const created = kept.find((backup) => backup.fileName === fileName) ?? {
    kind: bucket,
    fileName,
    createdAt: new Date().toISOString(),
    bytes,
  };
  return { outcome: "database_backups", keep, automaticKeep, backups: kept, created };
}

/** A backup of a standalone group (rule G): what it ranked out goes as soon as it has its name. */
function settleStandalone(databasePath: string, written: WrittenBackup<StandaloneBucket>): DatabaseBackupCreated {
  return settle(databasePath, written);
}

export function deleteDatabaseBackup(
  databasePath: string,
  fileName: string,
  options: BackupRetentionOptions = {},
): DatabaseBackupDeleteResult {
  if (!isSafeDatabaseBackupFileName(databasePath, fileName)) {
    return { outcome: "invalid_backup_file_name" };
  }

  const directory = options.directory ?? defaultBackupDirectory(databasePath);
  const keep = Math.max(1, Math.trunc(options.keep ?? DEFAULT_BACKUP_KEEP));
  const automaticKeep = Math.max(1, Math.trunc(options.automaticKeep ?? DEFAULT_AUTOMATIC_BACKUP_KEEP));
  const existing = listDatabaseBackups(databasePath, directory).find((backup) => backup.fileName === fileName);
  if (!existing) {
    return { outcome: "backup_not_found" };
  }

  try {
    const directoryStats = lstatSync(directory);
    if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
      return { outcome: "backup_not_found" };
    }
    const realDirectory = realpathSync(directory);
    const target = join(realDirectory, fileName);
    const targetStats = lstatSync(target);
    if (!targetStats.isFile() || targetStats.isSymbolicLink()) {
      return { outcome: "backup_not_found" };
    }
    const realTarget = realpathSync(target);
    if (dirname(realTarget) !== realDirectory || basename(realTarget) !== fileName) {
      return { outcome: "backup_not_found" };
    }
    unlinkSync(target);
  } catch {
    return { outcome: "backup_unavailable", reason: REASON_ZH.backupNotDeleted };
  }

  return {
    outcome: "backup_deleted",
    deleted: existing,
    keep,
    automaticKeep,
    backups: listDatabaseBackups(databasePath, directory),
  };
}

/**
 * A snapshot whose fate follows the write it was taken before: an upgrade, or a write a person asked for (an import, a
 * project or Session deletion). Nothing older is pruned until the write has committed, so a write that does not commit
 * leaves the older snapshots as it found them (B32 round 10, L-1). Its own goes only by `discard`; an upgrade calls it
 * only where enough other backups stay (`MigrationBackup.isSpare`), since the next attempt may use its backup (#676).
 * The older snapshots it ranked out are held open until `keep`, `discard` or `close`.
 */
export interface PendingBackup {
  readonly fileName: string;
  readonly bytes: number;
  /** The write committed: the snapshot stays, and what it ranked out goes. */
  keep(): DatabaseBackupCreated;
  /**
   * The write was shown to have rolled back whole: the snapshot copies the file as it still is, so it goes. One that was
   * there before this write (an upgrade's backup used again) is not this write's to remove and is only let go.
   */
  discard(): void;
  /**
   * Lets go of the snapshot and of what it ranked out without removing any; `keep` and `discard` end with it, and nothing
   * after it does anything, a `discard` included.
   */
  close(): void;
}

/** The backup an upgrade is made under. */
export interface MigrationBackup extends PendingBackup {
  /**
   * Whether this attempt made the backup and at least `MIGRATION_BACKUP_KEEP` others of the same upgrade are there, each
   * the database's own and passing its check now. Without the check, a file damaged later could be all that is left. Reads
   * the others newest first until enough pass: O(size) each. Only the write lock keeps the answer true.
   */
  isSpare(): boolean;
}

function pendingBackup(databasePath: string, written: WrittenBackup<PendingBucket>, made = true): PendingBackup {
  // Held like what it ranks out, so `discard` removes this file and never another that took its name.
  const own: HeldBackup[] = [];
  const close = (): void => {
    letGo(own);
    letGo(written.doomed);
  };
  try {
    if (made) own.push({ path: written.target, fd: openSync(written.target, "r") });
  } catch (error) {
    close();
    throw error;
  }
  return {
    fileName: basename(written.target),
    bytes: written.bytes,
    keep: () => {
      letGo(own);
      return settle(databasePath, written);
    },
    discard: () => {
      try {
        for (const { path, fd } of own) if (namesHeldFile(path, fd)) unlinkSync(path);
      } finally {
        close();
      }
    },
    close,
  };
}

const BACKUP_READER_BUSY_TIMEOUT_MS = 5000;

/*
 * A backup taken under a write lock this process holds on another connection: VACUUM INTO cannot run inside that
 * connection's own transaction, but a separate read-only connection reads the content from before it, in both
 * rollback-journal and WAL mode, as long as the transaction has written nothing yet (in rollback-journal mode a write
 * that spilled out of the page cache takes the lock readers need, and the read fails as busy). The holder of the write
 * lock is the only writer, so the copy is the state the write starts from, and no other process can write a second
 * backup of it.
 */
export function backupFromSeparateReader<T>(databasePath: string, backUp: (source: DatabaseSync) => T): T {
  const source = openDatabaseConnection(databasePath, { readOnly: true, busyTimeoutMs: BACKUP_READER_BUSY_TIMEOUT_MS });
  try {
    return backUp(source);
  } finally {
    source.close();
  }
}

/**
 * What state a backup copies is named by the copy itself (#676): `VACUUM INTO` of one state, by one SQLite version,
 * gives the same bytes every time, and equal bytes are equal content whatever wrote them. So nothing is read into
 * memory to name the state and nothing about it is kept beside or inside a backup.
 */
function sha256Of(fd: number): string {
  const hash = createHash("sha256");
  hashOpenFile(hash, fd);
  return hash.digest("hex");
}

/**
 * The newest pre-upgrade backup that is the same as the finished, unpublished copy at `copy` and that passes, now, the
 * check a new one passes. same(f) ⟺ f is a single-file database ∧ size(f) = size(copy) ∧ SHA-256(f) = SHA-256(copy) ∧
 * quick_check(f) ∧ the name still names the file that was read. The copy is hashed once, for every candidate; a
 * candidate of another size is not read. Any doubt is no answer: the copy is then published beside it.
 */
function findMigrationBackup(databasePath: string, directory: string, copy: string): string | undefined {
  const made = openSync(copy, "r");
  let size: number;
  let hash: string;
  try {
    size = fstatSync(made).size;
    hash = sha256Of(made);
  } finally {
    closeSync(made);
  }
  for (const { kind, fileName, bytes } of listDatabaseBackups(databasePath, directory)) {
    if (kind !== "migration" || bytes !== size) continue;
    const path = join(directory, fileName);
    let fd: number | undefined;
    try {
      fd = openSync(path, "r");
      if (!isSingleFileDatabase(fd) || sha256Of(fd) !== hash) continue;
      assertHealthy(path, "The backup");
      if (namesHeldFile(path, fd)) return fileName;
    } catch {
      // Damaged, unreadable or gone: not shown to be the same.
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  return undefined;
}

const migrationFilePrefix = (schemaVersion: number): string => `pre-migration-v${schemaVersion}-`;

/** The upgrade a backup is made under: the database it changes, the version it leaves and where its backups are. */
interface BackedUpUpgrade {
  readonly databasePath: string;
  readonly directory: string;
  readonly schemaVersion: number;
  readonly lineage: string | null;
}

/** Whether the folder holds `MIGRATION_BACKUP_KEEP` backups of this upgrade other than `fileName`, own and healthy. */
function hasEnoughOthers(upgrade: BackedUpUpgrade, fileName: string): boolean {
  const { databasePath, directory, schemaVersion, lineage } = upgrade;
  if (lineage === null) return false;
  const prefix = `${backupPrefix(databasePath)}${migrationFilePrefix(schemaVersion)}`;
  let others = 0;
  for (const backup of listDatabaseBackups(databasePath, directory)) {
    if (backup.fileName === fileName || !backup.fileName.startsWith(prefix)) continue;
    const path = join(directory, backup.fileName);
    const fd = holdOwnBackup(path, lineage);
    if (fd === undefined) continue;
    try {
      assertHealthy(path, "The backup");
      if (namesHeldFile(path, fd)) others += 1;
    } catch {
      // Damaged or gone: not one of them.
    } finally {
      closeSync(fd);
    }
    if (others >= MIGRATION_BACKUP_KEEP) return true;
  }
  return false;
}

/**
 * The backup an upgrade is made under, taken under its write lock before its first write. The copy is made first, in a
 * staging folder, and compared: when a backup of this very state is already there that one is used and the copy goes,
 * else the copy is published. Nothing that was there is removed until the upgrade commits, so an attempt that does not
 * commit leaves the folder with every file it had (#676); then the group goes down to its kept count, never the one used
 * here. Such an attempt adds a file only while the folder holds fewer than the kept count of this upgrade (`isSpare`).
 * `beforeUpgrade` is asked once that is settled, the copy gone or about to take its name; when it throws, the copy goes.
 */
export function backupDatabaseBeforeMigration(
  db: DatabaseSync,
  databasePath: string,
  schemaVersion: number,
  options: BackupRetentionOptions = {},
  beforeUpgrade: () => void = () => undefined,
): MigrationBackup {
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
    throw new TypeError("The pre-migration schema version must be a positive integer.");
  }
  const directory = options.directory ?? defaultBackupDirectory(databasePath);
  const lineage = lineageOf(db);
  const staged = stageBackup(db, databasePath, options);
  let same: string | undefined;
  try {
    same = findMigrationBackup(databasePath, directory, staged.file);
    if (same !== undefined) discardStaged(staged);
    beforeUpgrade();
  } catch (error) {
    discardStaged(staged);
    throw error;
  }
  const upgrade = { databasePath, directory, schemaVersion, lineage };
  if (same !== undefined) return reusedMigrationBackup(upgrade, same, options);
  const prefix = migrationFilePrefix(schemaVersion);
  const written = writeBackupFile(db, databasePath, { ...options, staged }, prefix, "migration");
  return {
    ...pendingBackup(databasePath, written),
    isSpare: () => hasEnoughOthers(upgrade, basename(written.target)),
  };
}

/** The backup `fileName`, found to be the one this attempt needs: it stays, and the others are ranked beside it. */
function reusedMigrationBackup(
  { databasePath, directory, lineage }: BackedUpUpgrade,
  fileName: string,
  options: BackupRetentionOptions,
): MigrationBackup {
  const target = join(directory, fileName);
  const room = MIGRATION_BACKUP_KEEP - 1;
  const reused: WrittenBackup<PendingBucket> = {
    bucket: "migration",
    directory,
    target,
    keep: Math.max(1, Math.trunc(options.keep ?? DEFAULT_BACKUP_KEEP)),
    automaticKeep: Math.max(1, Math.trunc(options.automaticKeep ?? DEFAULT_AUTOMATIC_BACKUP_KEEP)),
    bytes: statSync(target).size,
    doomed: holdStale(databasePath, directory, "migration", room, lineage, undefined, fileName),
  };
  return { ...pendingBackup(databasePath, reused, false), isSpare: () => false };
}

/** The writes a person asks for that are backed up first, with each one's file name prefix and retention group. */
export type PreWriteBackupKind = "project_deletion" | "session_deletion" | "import";

const PRE_WRITE_BACKUPS: Record<PreWriteBackupKind, readonly [string, PendingBucket]> = {
  project_deletion: ["pre-delete-", "deletion"],
  session_deletion: ["pre-session-delete-", "session_deletion"],
  import: ["pre-import-", "import"],
};

/**
 * The snapshot before an import or a deletion, named under that write's own lock (`runImmediateTransactionWithBackup`),
 * after the write gate passed there: no schema check of the copy, since a write the gate refuses never gets here and no
 * upgrade can land before the write commits. `staged`: a copy shown to hold the state under the lock; one is made now
 * when there is none.
 */
export function backupBeforeWrite(
  db: DatabaseSync,
  databasePath: string,
  kind: PreWriteBackupKind,
  options: BackupRetentionOptions & { readonly staged?: StagedSnapshot } = {},
): PendingBackup {
  const [filePrefix, bucket] = PRE_WRITE_BACKUPS[kind];
  const written = writeBackupFile(db, databasePath, options, filePrefix, bucket);
  return pendingBackup(databasePath, written);
}

export function backupDatabaseBeforeMaintenance(
  db: DatabaseSync,
  databasePath: string,
  options: BackupRetentionOptions = {},
): DatabaseBackupCreated {
  const written = writeBackupFile(db, databasePath, options, "pre-maintenance-", "maintenance");
  return settleStandalone(databasePath, written);
}

export function backupDatabase(
  db: DatabaseSync,
  databasePath: string,
  options: BackupWriteOptions = {},
): DatabaseBackupCreated {
  const kind = options.kind ?? "manual";
  const written = writeBackupFile(db, databasePath, options, `${kind}-`, kind, options.expectedSchemaVersion);
  return settleStandalone(databasePath, written);
}

/**
 * One automatic backup per day of the machine's own calendar, read in the server's zone on purpose: the schedule
 * belongs to the machine that keeps the database, not to whoever is viewing it, so no viewer zone applies here.
 * Due ⟺ the newest automatic backup that is this database's own (`holdOwnBackup`, the rotation's predicate) does not
 * exist or is of another local day. With lineage ⊥ the newest by name decides, or every check would make a backup.
 */
export function isBackupDue(
  databasePath: string,
  directory: string | undefined,
  now: Date,
  lineage: string | null,
): boolean {
  const folder = directory ?? defaultBackupDirectory(databasePath);
  const latest = listDatabaseBackups(databasePath, folder).find(
    (backup) =>
      backup.kind === "automatic" && (lineage === null || isOwnBackup(join(folder, backup.fileName), lineage)),
  );
  return !latest || toLocalCalendarDate(latest.createdAt) !== toLocalCalendarDate(now);
}

export type RestoreDatabaseErrorCode =
  | "RESTORE_VERIFY_FAILED"
  | "RESTORE_SOURCE_MISSING"
  | "RESTORE_SAME_FILE"
  | "RESTORE_NOT_DATABASE"
  | "RESTORE_SOURCE_CORRUPT"
  | "RESTORE_SCHEMA_TOO_NEW"
  | "RESTORE_UPGRADE_NOT_ALLOWED"
  | "RESTORE_DATABASE_IN_USE"
  | "RESTORE_TARGET_EXISTS"
  | "RESTORE_FILES_LOCKED"
  | "RESTORE_PREVIEW_CHANGED"
  | "RESTORE_PROJECT_ROOTS_COLLIDE";

/**
 * Always raised before the current database is replaced, so nothing was lost when it is thrown. With `previousKeptAs`,
 * the current database could not be put back under its own name: it is whole, unchanged, under that name instead.
 */
export class RestoreDatabaseError extends LanguageError {
  public readonly previousKeptAs?: string;

  public constructor(
    public readonly code: RestoreDatabaseErrorCode,
    text: string | LanguageText,
    options?: ErrorOptions & { previousKeptAs?: string },
  ) {
    super(text, options);
    this.name = "RestoreDatabaseError";
    if (options?.previousKeptAs) this.previousKeptAs = options.previousKeptAs;
  }
}

export interface RestorePathRemap {
  from: string;
  to: string;
}

export interface RestoreDatabaseResult {
  schemaVersion: number;
  projects: number;
  sessions: number;
  remapped: { projects: number; handoffSnapshots: number };
  /** Rows of the restored data that break a foreign key; every one was in the backup, and none was repaired (#665). */
  foreignKeyViolations: number;
  safetyBackup?: string;
  /**
   * The previous database could not be read, so it and its side files were renamed, unchanged; this names the database
   * file, or, when only side files were there, the first of them (its name ends in that side file's suffix).
   */
  previousKeptAs?: string;
}

interface InspectedDatabase {
  schemaVersion: number;
  /** U(x), the one definition: opening or restoring the file would bring it to a later schema version. */
  needsMigration: boolean;
  projects: number;
  sessions: number;
}

export type BackupInspection =
  | ({ status: "ok" } & InspectedDatabase)
  | { status: "newer-schema"; schemaVersion: number }
  | { status: "not-database" }
  | { status: "corrupt"; detail?: string }
  | { status: "unreadable" };

const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;
const SQLITE_CANTOPEN = 14;
const SQLITE_PERM = 3;
const SQLITE_READONLY = 8;
const SQLITE_IOERR = 10;

function sqliteResultCode(error: unknown): number | undefined {
  const { errcode } = (error ?? {}) as { errcode?: unknown };
  return typeof errcode === "number" ? errcode & 0xff : undefined;
}

function classifyOpenFailure(error: unknown): BackupInspection {
  const code = sqliteResultCode(error);
  if (code === SQLITE_NOTADB) return { status: "not-database" };
  if (isDatabaseBusyError(error)) return { status: "unreadable" };
  if (code === SQLITE_CANTOPEN || code === SQLITE_PERM || code === SQLITE_READONLY || code === SQLITE_IOERR) {
    return { status: "unreadable" };
  }
  if (code === SQLITE_CORRUPT) return { status: "corrupt" };
  const fsCode = (error as { code?: unknown } | null)?.code;
  if (fsCode === "EACCES" || fsCode === "EPERM" || fsCode === "EBUSY" || fsCode === "ENOENT") {
    return { status: "unreadable" };
  }
  return { status: "not-database" };
}

/** The schema version is decided before the integrity check, so a newer App's file is reported as such. Never throws. */
export function inspectDatabaseBackup(
  source: string,
  options: { integrity?: boolean; full?: boolean } = {},
): BackupInspection {
  let db: DatabaseSync | undefined;
  try {
    db = openDatabaseConnection(source, { readOnly: true });
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
        (row) => row.name,
      ),
    );
    if (!tables.has("projects") || !tables.has("sessions")) return { status: "not-database" };
    const schemaVersion = tables.has("schema_migrations")
      ? ((db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number | null })
          .version ?? 0)
      : 0;
    if (schemaVersion > LATEST_SCHEMA_VERSION) return { status: "newer-schema", schemaVersion };
    if (options.integrity !== false) {
      const pragma = options.full ? "integrity_check" : "quick_check";
      const checked = db.prepare(`PRAGMA ${pragma}`).get() as Record<string, string> | undefined;
      if (checked?.[pragma] !== "ok") {
        return { status: "corrupt", detail: checked?.[pragma] ?? "no result" };
      }
    }
    const count = (table: string): number =>
      (db?.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total;
    return {
      status: "ok",
      schemaVersion,
      needsMigration: schemaVersion < LATEST_SCHEMA_VERSION,
      projects: count("projects"),
      sessions: count("sessions"),
    };
  } catch (error) {
    return classifyOpenFailure(error);
  } finally {
    try {
      db?.close();
    } catch {
      // Best effort.
    }
  }
}

function inspectSnapshot(source: string): InspectedDatabase {
  const found = inspectDatabaseBackup(source, { full: true });
  if (found.status === "ok") return found;
  if (found.status === "newer-schema") {
    throw new RestoreDatabaseError(
      "RESTORE_SCHEMA_TOO_NEW",
      `The file uses schema version ${found.schemaVersion}, newer than this version supports (${LATEST_SCHEMA_VERSION}); update Work Intelligence first.`,
    );
  }
  if (found.status === "not-database") {
    throw new RestoreDatabaseError("RESTORE_NOT_DATABASE", "The file is not a Work Intelligence database.");
  }
  throw new RestoreDatabaseError(
    "RESTORE_SOURCE_CORRUPT",
    `The file to restore failed its integrity check: ${found.status === "corrupt" ? (found.detail ?? "damaged") : "unreadable"}`,
  );
}

const UPGRADE_NOT_ALLOWED_MESSAGE =
  "The file to restore is from an older version, and it may not be upgraded at the location of this database. Nothing was changed.";
const IN_USE_MESSAGE = "The database is in use. Stop the API server and close Agents first.";
const NAME_HELD_MESSAGE =
  "The database is in use, or another restore or the creation of this database is in progress. Stop the API server and close Agents, wait for the other restore to finish, check the database, and restore again.";

function previewChangedError(): RestoreDatabaseError {
  return new RestoreDatabaseError(
    "RESTORE_PREVIEW_CHANGED",
    "The current database or the file to restore changed after it was compared. Nothing was changed.",
  );
}

function inUseError(): RestoreDatabaseError {
  return new RestoreDatabaseError("RESTORE_DATABASE_IN_USE", IN_USE_MESSAGE);
}

const SQLITE_READONLY_ROLLBACK = 776;
const SQLITE_IOERR_LOCK = 3850;

/**
 * Whether a regular file is at `path`, the one thing SQLite can hold revisions in. Nothing there, or a folder or
 * another kind of entry in its place, holds no revisions to go past and no connection: certain, not an error to
 * classify (`fileFailure`).
 */
function holdsDatabaseFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

/**
 * Rule V2, a classification of SQLite's primary result codes (general code): what a failed open, lock or read of a
 * database file the restore is about to move, or has moved aside, says about it.
 * - `damaged`: there is nothing in it a restore could read or must go past: not a database (SQLITE_NOTADB 26), damaged
 *   (SQLITE_CORRUPT 11), or a hot rollback journal beside it (776, or `DATABASE_NEEDS_RECOVERY` from the factory's look
 *   before a writable open), which no read may apply (#677). Such a file leaves whole with its set (the rescue of a
 *   broken database) and counts as having no revisions.
 * - `busy`: another connection holds its lock (SQLITE_BUSY 5, SQLITE_LOCKED 6).
 * - `unknown`: anything else (SQLITE_IOERR 10, SQLITE_CANTOPEN 14, SQLITE_FULL 13, SQLITE_NOMEM 7, permissions, an error
 *   with no code): the file may hold revisions that could not be read, which is never counted as none.
 * Nothing to open is no error: the callers look first (`holdsDatabaseFile`).
 */
function fileFailure(error: unknown): "damaged" | "busy" | "unknown" {
  if (
    isNotDatabaseError(error) ||
    (error as { errcode?: unknown } | null)?.errcode === SQLITE_READONLY_ROLLBACK ||
    (error as { code?: unknown } | null)?.code === "DATABASE_NEEDS_RECOVERY"
  )
    return "damaged";
  return isDatabaseBusyError(error) ? "busy" : "unknown";
}

/**
 * Decision D3-B: one look, with no wait, at whether a connection outside the name lock holds the database at the
 * name: an older Work Intelligence that predates the lock, sqlite3, a database browser. Best effort, general code, and
 * no part of what keeps product connections apart (X alone does that, rule R1): one may open the file right after the
 * look, which is why the documentation still asks to close such programs first. Called only under this restore's X,
 * so the opens below take no S (E3, `holdDatabaseName`) instead of waiting on the restore's own X through the factory.
 * The factory's read-only look comes first and answers a hot journal before anything could apply it (`damaged`, not in
 * use: the file leaves whole with its set, #677); a file that is not a database or is damaged is not in use either.
 * Busy is in use; any other failure goes up as it is, before anything was moved.
 * "Not in use" rests on one thing only: the look held the file's exclusive lock, shown to be held (rule W,
 * `holdFileExclusively`). A file this user cannot write is opened read-only by SQLite without saying so, and the lock
 * then cannot be shown, so it cannot be known that no other program is in the middle of a write: decision D3-C refuses
 * the restore with `RESTORE_FILES_LOCKED` (`notLockable`), nothing moved, in both journal modes (in rollback mode rule W
 * answers SQLITE_READONLY; in WAL mode SQLite cannot lock the file at all, SQLITE_IOERR_LOCK).
 */
function heldOutsideTheLock(databasePath: DatabaseName): boolean {
  if (!holdsDatabaseFile(databasePath)) return false;
  let probe: DatabaseSync | undefined;
  try {
    probe = openDatabaseConnection(databasePath, { busyTimeoutMs: 0 });
    holdFileExclusively(probe);
    return false;
  } catch (error) {
    const failure = fileFailure(error);
    if (failure === "unknown") throw notLockable(error) ?? error;
    return failure === "busy";
  } finally {
    probe?.close();
  }
}

/**
 * The exclusive lock of `db`'s file, kept until the connection closes (`locking_mode = EXCLUSIVE`) and shown to be held
 * (rule W, `assertWriteLock`); busy while any other connection holds a lock on the file, SQLITE_READONLY when this user
 * cannot write it. The transaction ends with `ROLLBACK`, which in exclusive locking mode keeps the lock (measured on
 * Node 24's SQLite: another connection is still refused busy), so the file is left byte for byte as it was even where
 * the proof freed pages (a file in incremental auto-vacuum mode); `COMMIT` would write them (#677: a look changes
 * nothing). Used by the two locks the restore takes on files it does not own: the look (D3) and a kept set (`holdKept`).
 */
function holdFileExclusively(db: DatabaseSync): void {
  db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
  assertWriteLock(db);
  db.exec("ROLLBACK");
}

/** A copy whose check cannot be run is refused like one that fails it. */
function verifying<T>(check: () => T): T {
  try {
    return check();
  } catch (error) {
    throw new RestoreDatabaseError("RESTORE_VERIFY_FAILED", DATABASE_STOP.restoredCopyUnhealthy, { cause: error });
  }
}

/**
 * Checked after migration and remap, because the snapshot check ran before them. `before` is what the backup broke
 * already: a violation it had is its content, one it did not have was made here (#665). Answers how many are left.
 */
function assertRestoredCopyHealthy(db: DatabaseSync, before: ReadonlyMap<string, number>): number {
  const { intact, after } = verifying(() => {
    const checked = db.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check: string }>;
    return {
      intact: checked.length === 1 && checked[0]?.integrity_check === "ok",
      after: foreignKeyViolations(db),
    };
  });
  if (!intact || !addsNoViolation(before, after)) {
    throw new RestoreDatabaseError("RESTORE_VERIFY_FAILED", DATABASE_STOP.restoredCopyUnhealthy);
  }
  return countViolations(after);
}

/**
 * What a failed read of a kept set's revisions leaves the restore (rule V2): `undefined`, no revisions to go past, for a
 * damaged file (`fileFailure`); else the restore stops with the set kept: `RESTORE_DATABASE_IN_USE` when another holds
 * it, the error itself for anything else (reported with the set as files that are held, `stoppedAfterTakingAside`).
 */
function noRevisionsOrStop(error: unknown): undefined {
  const failure = fileFailure(error);
  if (failure === "damaged") return undefined;
  throw failure === "busy" ? inUseError() : error;
}

/**
 * Reads a kept set's revisions once, without writing (#677) and without its lock: its revisions, or what
 * `noRevisionsOrStop` makes of the failure. Read under the restore's X, after the set left the name, so no product
 * connection is on it (rule R1) and what it reads is every revision a product connection gave that set.
 */
function readCurrentRevisions(databasePath: string): ChangeRevisions | undefined {
  let reader: DatabaseSync | undefined;
  try {
    reader = openDatabaseConnection(databasePath, { readOnly: true });
    return readChangeRevisions(reader);
  } catch (error) {
    return noRevisionsOrStop(error);
  } finally {
    try {
      reader?.close();
    } catch {
      // The answer is already known.
    }
  }
}

const HELD_OPEN_MESSAGE =
  "The current database's file is open in another program (an antivirus scanner, an indexer, a database browser), so it could not be moved; nothing was changed. Try again in a moment.";
const NOT_PERMITTED_MESSAGE =
  "This user may not rename the current database's file (the file is read-only or locked against changes, or its folder cannot be written to), so it could not be moved; nothing was changed. Check the permissions of the file and its folder, then restore again.";
const WINDOWS_DENIED_MESSAGE =
  "The current database's file could not be moved: another program has it open (an antivirus scanner, an indexer, a database browser), or this user may not rename it; Windows reports both the same way. Nothing was changed. Close such programs, check the file's permissions, and restore again.";
const NOT_WRITABLE_MESSAGE =
  "This user may not write the current database's file, so the restore could not lock it and cannot tell whether another program is in the middle of a write to it; nothing was changed. Make the file writable for this user, or move it away yourself, then restore again.";
const WINDOWS_NOT_WRITABLE_MESSAGE =
  "This user may not write the current database's file (it is marked read-only, or its permissions do not allow this user to write it), so the restore could not lock it and cannot tell whether another program is in the middle of a write to it; nothing was changed. Clear the read-only attribute or give this user write access, or move the file away yourself, then restore again.";
const NOT_LOCKABLE_MESSAGE =
  "SQLite could not lock the current database's file (a disk I/O error while locking): this user may not write the file or the files beside it, or its file system does not support locking. Nothing was changed. Check the permissions of the file and its folder, then restore again.";

/**
 * What a failed claim of the database file (its rename in `takeAside`, after which nothing was moved) says, from the
 * rename's errno, decided here only (general code, one table). A Work Intelligence connection is never the cause: it
 * holds S from before it opens the file, so the restore never gets X while one is open (rule R1).
 * - EPERM, EACCES, EROFS: the rename was not permitted (a read-only or immutable file, a folder this user cannot write,
 *   a read-only volume). On Windows a file another program holds open answers EPERM or EACCES too, so there the
 *   message names both causes.
 * - SQLITE_READONLY (8, any extended code; a hot journal's 776 never gets here, it is a damaged file) from the look
 *   (decision D3-C, `notLockable`): this user may not write the file, so its lock could not be shown to be held (rule
 *   W); SQLITE_IOERR_LOCK (3850): the same file in WAL mode, which SQLite cannot lock at all.
 * - anything else (EBUSY and the like): another program holds the file.
 * The code stays `RESTORE_FILES_LOCKED` either way; only the words follow the cause.
 * @internal test-only `platform` lets the Windows wording be checked on any platform.
 */
export function claimFailureMessage(error: unknown, platform: NodeJS.Platform = process.platform): string {
  const errcode = (error as { errcode?: unknown } | null)?.errcode;
  if (errcode === SQLITE_IOERR_LOCK) return NOT_LOCKABLE_MESSAGE;
  if (sqliteResultCode(error) === SQLITE_READONLY) {
    return platform === "win32" ? WINDOWS_NOT_WRITABLE_MESSAGE : NOT_WRITABLE_MESSAGE;
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (code !== "EPERM" && code !== "EACCES" && code !== "EROFS") return HELD_OPEN_MESSAGE;
  return platform === "win32" ? WINDOWS_DENIED_MESSAGE : NOT_PERMITTED_MESSAGE;
}

/**
 * Decision D3-C: the look could not hold the current database file's lock because this user may not write the file
 * (SQLITE_READONLY from rule W in rollback mode, SQLITE_IOERR_LOCK in WAL mode), so "nobody else is using it" cannot be
 * shown and the restore stops, nothing moved; `undefined` for any other failure, which goes up as it is.
 */
function notLockable(error: unknown): RestoreDatabaseError | undefined {
  const errcode = (error as { errcode?: unknown } | null)?.errcode;
  if (sqliteResultCode(error) !== SQLITE_READONLY && errcode !== SQLITE_IOERR_LOCK) return undefined;
  return new RestoreDatabaseError("RESTORE_FILES_LOCKED", claimFailureMessage(error), { cause: error });
}

/**
 * What a kept set is made of, after its name (#659 M-r2, `takeAside`): the database file, the same file while it is
 * leaving the database's name, then the side files. The first found is the name a restore reports; a set that held only
 * side files is reported by the first of them (its name then ends in that suffix).
 */
const KEPT_SET_SUFFIXES = ["", LEAVING_MARK, ...SQLITE_SIDE_FILE_SUFFIXES] as const;

/** The name a kept set is reported by, or `undefined` once nothing of it is left (its restore backed it up and removed it). */
function keptName(kept: string | undefined): string | undefined {
  const found = kept === undefined ? undefined : KEPT_SET_SUFFIXES.map((suffix) => `${kept}${suffix}`).find(pathExists);
  return found === undefined ? undefined : basename(found);
}

/**
 * A restore that had moved the current database's files aside stops: they stay whole, unchanged, where they are, and its
 * error names them. The database's own name is left empty; the next restore fills it (and finishes moving a set that
 * was still leaving). A `RestoreDatabaseError` keeps its code; any other failure is reported as files that are held.
 */
function stoppedAfterTakingAside(error: unknown, kept: string | undefined): unknown {
  const name = keptName(kept);
  if (name === undefined || (error instanceof RestoreDatabaseError && error.previousKeptAs)) return error;
  if (error instanceof RestoreDatabaseError) {
    return new RestoreDatabaseError(error.code, error.text, { cause: error.cause, previousKeptAs: name });
  }
  return new RestoreDatabaseError(
    "RESTORE_FILES_LOCKED",
    `The restore did not finish. The current database's files were not changed: they are kept together under names starting with "${name}" in the same folder. Close other programs that use this database and restore again.`,
    { cause: error, previousKeptAs: name },
  );
}

/** Renames `from`; false when nothing is there (the set has no such file). */
function moveIfThere(from: string, to: string): boolean {
  try {
    renameSyncWithRetry(from, to);
    return true;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "ENOENT") return false;
    throw error;
  }
}

/** The sets a restore kept beside the database at this path, each once whichever of its files are there. */
export function keptBesideDatabase(path: string): DeleteProjectResult["keptByRestore"] {
  const databasePath = databaseName(path);
  const folder = dirname(databasePath);
  const prefix = `${basename(databasePath)}${KEPT_SET_MARK}`;
  const sets = new Set(
    readdirSync(folder)
      .filter((name) => name.startsWith(prefix))
      .map((name) => {
        const suffix = KEPT_SET_SUFFIXES.find((end) => end !== "" && name.endsWith(end)) ?? "";
        return name.slice(0, name.length - suffix.length);
      }),
  );
  return sets.size > 0 ? { folder, count: sets.size } : undefined;
}

/** The kept sets in the database's folder whose database file is still leaving the database's name, by full path. */
function leavingSets(databasePath: string): string[] {
  const prefix = `${basename(databasePath)}${KEPT_SET_MARK}`;
  return readdirSync(dirname(databasePath))
    .filter((name) => name.startsWith(prefix) && name.endsWith(LEAVING_MARK))
    .map((name) => join(dirname(databasePath), name.slice(0, -LEAVING_MARK.length)));
}

function undecidable(databasePath: string, names: readonly string[]): RestoreDatabaseError {
  return new RestoreDatabaseError(
    "RESTORE_FILES_LOCKED",
    `The folder holds files that cannot be told apart (${names.join(", ")}): more than one database file is leaving "${basename(databasePath)}", or one is leaving while a database is there. Nothing was moved. Do not delete these files; report this.`,
  );
}

/**
 * Moves everything at the database's name (its file, then each side file) to one kept set in the same folder, and
 * answers that set's name, or `undefined` when nothing was there (#659 M-r2). Called only while the restore holds the
 * name (X, rule M), so it is the only process moving these names. Files only ever leave the name; nothing is ever moved
 * back (rule I3), so no failure here can replace or split a set.
 *
 * The names are closed forms of one id τ: `kept(τ) = <db>.replaced-τ`, the database file's name while it leaves is
 * `kept(τ).leaving`, a side file's is `kept(τ) + suffix`. The rename of the database file to `leaving(τ)` records in a
 * name that the set is leaving (rule I1 by X: one holder at a time); while it exists the database's name holds no
 * database file, so a side file still there belongs to τ (rule I2: under X nobody else can put a database file at the
 * name, and SQLite makes side files only beside a file it has open there). A holder killed on the way leaves
 * `leaving(τ)`; the next holder takes the same τ and moves the same files to the same names (ENOENT is "this set has no
 * such file"), and the rename of `leaving(τ)` to `kept(τ)` closes the set last. Idempotent forward moves with the intent
 * written in a name: one folder listing (O(n)), at most five renames.
 *
 * Refused with nothing moved: two sets leaving, or one leaving while a database file is at the name (only another
 * program makes those), and a database file that will not move (another program holds it on Windows).
 */
function takeAside(databasePath: DatabaseName): string | undefined {
  const leaving = leavingSets(databasePath);
  const there = pathExists(databasePath);
  if (leaving.length > 1 || (leaving.length === 1 && there)) {
    throw undecidable(
      databasePath,
      leaving.map((kept) => basename(`${kept}${LEAVING_MARK}`)),
    );
  }
  const kept = leaving[0] ?? `${databasePath}${KEPT_SET_MARK}${timestamp(new Date())}-${randomUUID().slice(0, 8)}`;
  if (there) {
    try {
      renameSyncWithRetry(databasePath, `${kept}${LEAVING_MARK}`);
    } catch (error) {
      throw new RestoreDatabaseError("RESTORE_FILES_LOCKED", claimFailureMessage(error), { cause: error });
    }
  }
  try {
    for (const suffix of SQLITE_SIDE_FILE_SUFFIXES) moveIfThere(`${databasePath}${suffix}`, `${kept}${suffix}`);
    moveIfThere(`${kept}${LEAVING_MARK}`, kept);
  } catch (error) {
    throw stoppedAfterTakingAside(error, kept);
  }
  return keptName(kept) === undefined ? undefined : kept;
}

/**
 * A kept set's revisions and, when its lock can be had, its safety backup (#659 M-r2, rules I4, V1 and V2). Opened by
 * its kept name with no wait and locked exclusively (SQLite folds a WAL left beside it into the file on that open,
 * since `takeAside` moved it to the same prefix): the backup then covers the whole set, and nobody can commit to it
 * until `holder` closes, after the restore published. The lock is shown to be held (`holdFileExclusively`, rule W): a set
 * this user cannot write answers SQLITE_READONLY instead of a shared lock taken for an exclusive one. A damaged file
 * (`fileFailure`) has no lock, no backup and no revisions, and so has a set whose main entry is no file
 * (`holdsDatabaseFile`). Any other failure to lock it (another program holds it, a file this user cannot write) leaves
 * no backup, so the set is kept and reported (`previousKeptAs`);
 * the revisions are then read without the lock (`readCurrentRevisions`). Revisions that cannot be read, here or there,
 * stop the restore with the set kept (`noRevisionsOrStop`): they are never counted as none. A backup that cannot be
 * written (a full disk, a read-only folder) leaves the set as it is, with its revisions read.
 */
function holdKept(
  kept: string,
  databasePath: string,
  backup: BackupRetentionOptions | undefined,
  source: string,
): { revisions?: ChangeRevisions; safetyBackup?: string; holder?: DatabaseSync } {
  if (!holdsDatabaseFile(kept)) return {};
  let holder: DatabaseSync | undefined;
  try {
    holder = openDatabaseConnection(kept, { busyTimeoutMs: 0, backupDirectory: backup?.directory });
    holdFileExclusively(holder);
  } catch (error) {
    holder?.close();
    return { revisions: fileFailure(error) === "damaged" ? undefined : readCurrentRevisions(kept) };
  }
  let revisions: ChangeRevisions | undefined;
  try {
    revisions = readChangeRevisions(holder);
  } catch (error) {
    holder.close();
    return { revisions: noRevisionsOrStop(error) };
  }
  try {
    const options = { ...backup, spared: source };
    const written = writeBackupFile(holder, databasePath, options, "pre-restore-", "restore");
    const safetyBackup = settleStandalone(databasePath, written).created.fileName;
    return { revisions, safetyBackup, holder };
  } catch {
    holder.close();
    return { revisions };
  }
}

function moveProjectRoots(db: DatabaseSync, remap: readonly RestorePathRemap[]): number {
  const projects = db.prepare("SELECT id, root_path AS rootPath FROM projects ORDER BY id").all() as Array<{
    id: string;
    rootPath: string;
  }>;
  const { moves, collision } = projectRootMoves(projects, remap);
  if (collision) {
    const [first, second] = collision.roots;
    throw new RestoreDatabaseError(
      "RESTORE_PROJECT_ROOTS_COLLIDE",
      `Two projects would get the same folder ${collision.target}: ${first} and ${second}. Give each its own --remap-root. They are applied in the order written, each to what the ones before it gave: to swap two folders, move one to a temporary folder first. Nothing was changed.`,
    );
  }
  const update = db.prepare("UPDATE projects SET root_path = ? WHERE id = ?");
  // Through the ids first: a root may move to where another one is moving from, and `root_path` is unique.
  for (const { id } of moves) update.run(id, id);
  for (const { id, rootPath } of moves) update.run(rootPath, id);
  return moves.length;
}

function moveHandoffPaths(db: DatabaseSync, remap: readonly RestorePathRemap[]): number {
  const snapshots = db
    .prepare("SELECT id, source_path AS path FROM raw_snapshots WHERE source_path IS NOT NULL")
    .all() as Array<{ id: string; path: string }>;
  const update = db.prepare("UPDATE raw_snapshots SET source_path = ? WHERE id = ?");
  let moved = 0;
  for (const { id, path } of snapshots) {
    const next = remap.reduce(remapPathPrefix, path);
    if (next === path) continue;
    update.run(next, id);
    moved += 1;
  }
  return moved;
}

/**
 * Builds the restored copy at `staging` from `source` and checks it, touching nothing of the current database: copied
 * through SQLite, not the file system, so writes still in the source's WAL are included; upgraded and remapped in one
 * transaction; checked whole. Closed when it returns, so no WAL is left beside it.
 */
function buildCopy(
  source: string,
  staging: string,
  remap: readonly RestorePathRemap[],
  initializeStaging: (database: DatabaseSync) => void,
): Pick<RestoreDatabaseResult, "remapped" | "foreignKeyViolations"> {
  const remapped = { projects: 0, handoffSnapshots: 0 };
  let violations: number;
  const reader = openDatabaseConnection(source, { readOnly: true });
  try {
    reader.prepare("VACUUM INTO ?").run(staging);
  } finally {
    reader.close();
  }
  chmodSync(staging, 0o600);
  const db = openDatabaseConnection(staging);
  try {
    const before = verifying(() => foreignKeyViolations(db));
    initializeStaging(db);
    db.exec("BEGIN IMMEDIATE");
    remapped.projects = moveProjectRoots(db, remap);
    remapped.handoffSnapshots = moveHandoffPaths(db, remap);
    // What the copy carries was derived from the database it came from: projections build again from these facts.
    clearDerived(db);
    db.exec("COMMIT");
    violations = assertRestoredCopyHealthy(db, before);
  } finally {
    // Closing rolls back a transaction left open; the copy is discarded with it.
    db.close();
  }
  return { remapped, foreignKeyViolations: violations };
}

/**
 * Rule V1 (closed form): R_new = max(R_replaced, R_source) + 1 for `data_revision` and `audit_revision` each, and a new
 * `database_id`, so a reader keyed by `(database_id, revision)` never takes the restored file for the one it replaced.
 * The rows go back too, so the file counts what is changed from now on under a new author (`row-versions.ts`).
 * `replaced` is the set actually moved off the name, read under X (`holdKept`); `undefined` only when there was none,
 * it is damaged, or it holds side files and no database file (rule V2), counted as 0. A WAL without its database file
 * may hold pages of `change_revisions`, but SQLite reads a WAL only beside its database file, so that set is kept
 * unread (`previousKeptAs`) and the new `database_id` keeps a reader keyed by `(database_id, revision)` from taking the
 * restored file for its continuation.
 */
function stamp(staging: string, replaced: ChangeRevisions | undefined): void {
  const db = openDatabaseConnection(staging);
  try {
    const restored = readChangeRevisions(db);
    db.prepare(
      `UPDATE change_revisions
       SET database_id = ?, data_revision = ?, audit_revision = ?, author = ?
       WHERE singleton = 1`,
    ).run(
      randomUUID(),
      Math.max(replaced?.dataRevision ?? 0, restored.dataRevision) + 1,
      Math.max(replaced?.auditRevision ?? 0, restored.auditRevision) + 1,
      newVersionAuthor(),
    );
  } finally {
    db.close();
  }
}

/**
 * Puts the checked copy at the database's name after `takeAside` emptied it, and settles the set it moved: deleted only
 * by this restore, holding the set's lock, with its safety backup written and its own copy published (rule I4); else
 * kept where it is and reported. The name is taken only by `publishDatabaseFile`, never over a file there (rule I3): a
 * database published there meanwhile (another restore) wins, and this restore stops in use with its set kept.
 */
function swapIn(
  staging: string,
  databasePath: DatabaseName,
  backupName: string,
  kept: string | undefined,
  backup: BackupRetentionOptions | undefined,
  source: string,
  publishing: PublishingFile | undefined,
): Pick<RestoreDatabaseResult, "safetyBackup" | "previousKeptAs"> {
  const held = kept !== undefined && pathExists(kept) ? holdKept(kept, backupName, backup, source) : {};
  try {
    stamp(staging, held.revisions);
    publishing?.(staging, databasePath);
    if (!publishDatabaseFile(staging, databasePath)) throw inUseError();
  } finally {
    held.holder?.close();
  }
  if (kept === undefined) return {};
  if (held.safetyBackup === undefined) return { previousKeptAs: keptName(kept) };
  for (const suffix of KEPT_SET_SUFFIXES) {
    try {
      rmSync(`${kept}${suffix}`, { force: true });
    } catch {
      // A copy of what the safety backup holds; the restore is done.
    }
  }
  return { safetyBackup: held.safetyBackup };
}

/**
 * Replaces the database with a checked copy of `source` (#659 M-r2, p1x6). In order: the source is checked; a source
 * that would be upgraded is refused unless its destination is the approved one (`upgradeAllowedAt`), before any file is
 * made or removed; X on the
 * database's name is taken with no wait and released at once, so a name a product connection holds is refused before
 * the copy is built (`RESTORE_DATABASE_IN_USE`, nothing touched); the copy is built and checked aside, outside any lock
 * (it may take long). Then X again, with no wait (rule M; held by another restore, a creation, or S of any product
 * connection: `RESTORE_DATABASE_IN_USE`, nothing touched, nothing taken over), and under it: the one look for a
 * connection outside the name lock (`heldOutsideTheLock`, decision D3-B: after X, before `takeAside`, once), `takeAside`
 * (finishing a set an earlier holder killed on the way left), the safety backup and stamp (`swapIn`), the publish, the
 * kept set's removal; every file of the name is opened by the name the hold hands over. After `takeAside` there is no
 * "nothing changed" outcome: the set is backed up and removed, or kept and reported (`previousKeptAs`), and a restore
 * that stops reports where it is. X is the one answer for product connections (rule R1): every one holds S from before
 * it opens the file until it closes (`openAttached`), so none is on the name while the restore moves it. The look is
 * only for programs outside the lock, so one found there is found after the copy was built; one that opens the file
 * after the look is outside these rules (U1-A). With `expected`, the source is checked after the copy and the database
 * under X before `takeAside`.
 */
export function restoreDatabase(options: {
  source: string;
  databasePath: string;
  /**
   * a: the name (`databaseName`) at which the caller found, just now, that a database may be upgraded, or `null` where it
   * may not (`upgradeAllowedAt` in `@work-intelligence/shared/storage-risk-node`). The restore is refused if and only if
   * U(source) and T(databasePath) is not a (#666): a name, not a yes, so an approval of one place is none for another,
   * nor for this path once its link points elsewhere. A source of this version is restored anywhere.
   */
  upgradeAllowedAt: string | null;
  remap?: readonly RestorePathRemap[];
  initializeStaging: (database: DatabaseSync) => void;
  /** Where the safety backup goes and how many are kept: the whole of what the caller's own backups use. */
  backup?: BackupRetentionOptions;
  /** The destination has to be a new database: anything at the name refuses the restore, and nothing there is moved. */
  targetMustBeNew?: boolean;
  publishing?: PublishingFile;
  /**
   * The keys `compareBackup` gave when the restore was confirmed. The source is checked after it is copied and the
   * current database under X before it is moved, so a restore that goes on replaced what was compared with what was
   * compared; a mismatch is `RESTORE_PREVIEW_CHANGED` with nothing changed. Absent: no check.
   */
  expected?: RestoreExpectation;
}): RestoreDatabaseResult {
  const { source, expected } = options;
  // The name the path stands for, T(p) (`databaseName`): a link at the path stays a link and the restore puts the file
  // where it points, existing or not, under the same name lock any alias of the path takes (#659 red team p1b L-r1,
  // M-r2). Backups keep the path as given, so they are named and placed as the store that opens that path does.
  const databasePath = databaseName(options.databasePath);
  if (!existsSync(source)) {
    throw new RestoreDatabaseError("RESTORE_SOURCE_MISSING", "The file to restore does not exist.");
  }
  if (existsSync(databasePath) && pathsReferToSameFile(source, databasePath)) {
    throw new RestoreDatabaseError("RESTORE_SAME_FILE", "The file to restore is the current database.");
  }
  const inspected = inspectSnapshot(source);
  if (inspected.needsMigration && databasePath !== options.upgradeAllowedAt) {
    throw new RestoreDatabaseError("RESTORE_UPGRADE_NOT_ALLOWED", UPGRADE_NOT_ALLOWED_MESSAGE);
  }
  if (!holdDatabaseName(databasePath, 0, () => true)) {
    throw new RestoreDatabaseError("RESTORE_DATABASE_IN_USE", NAME_HELD_MESSAGE);
  }

  // This restore's own directory beside the database (the same disk): its copy is built, checked and published from a
  // name no other restore can reach, and whatever is left of it leaves with the directory.
  const directory = dirname(databasePath);
  cleanupOrphanedStagingDirectories(directory);
  const own = join(directory, stagingDirectoryName());
  mkdirSync(own, { mode: 0o700 });
  const staging = join(own, basename(databasePath));
  try {
    const built = buildCopy(source, staging, options.remap ?? [], options.initializeStaging);
    // After the copy, so that an unchanged key means the copy read the bytes that were compared.
    if (expected && sourceKey(source) !== expected.source) throw previewChangedError();
    const swapped = holdDatabaseName(databasePath, 0, (name) => {
      if (options.targetMustBeNew) {
        try {
          assertNameFree(name);
        } catch (error) {
          throw new RestoreDatabaseError("RESTORE_TARGET_EXISTS", (error as Error).message, { cause: error });
        }
      }
      if (heldOutsideTheLock(name)) throw inUseError();
      // Under X and before `takeAside`: earlier misses writes made while the copy was built, later leaves no way back.
      if (expected?.current !== undefined && currentKey(name) !== expected.current) throw previewChangedError();
      const kept = options.targetMustBeNew ? undefined : takeAside(name);
      try {
        return swapIn(staging, name, options.databasePath, kept, options.backup, source, options.publishing);
      } catch (error) {
        throw stoppedAfterTakingAside(error, kept);
      }
    });
    if (!swapped) throw new RestoreDatabaseError("RESTORE_DATABASE_IN_USE", NAME_HELD_MESSAGE);
    const { projects, sessions } = inspected;
    return { projects, sessions, schemaVersion: LATEST_SCHEMA_VERSION, ...built, ...swapped.done };
  } finally {
    try {
      rmSync(own, { recursive: true, force: true });
    } catch {
      // Once this process is gone, the next restore or creation in this folder removes it.
    }
  }
}
