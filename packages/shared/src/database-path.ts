import { lstatSync, readdirSync } from "node:fs";
import { basename, dirname, posix, win32 } from "node:path";
import { parseBackupName } from "./backup-name.js";
import { SQLITE_SIDE_FILE_SUFFIXES } from "./sqlite-side-files.js";

export interface ResolveDatabasePathOptions {
  baseDirectory: string;
  fallback: string;
  platform?: NodeJS.Platform;
}

const DRIVE_RELATIVE_PATH = /^[A-Za-z]:(?![\\/])/;

function pathApi(platform: NodeJS.Platform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

/**
 * A Windows drive-relative path such as `C:Users\me\data.sqlite`: what a shell leaves after swallowing backslashes; it
 * silently points at the current directory of drive C.
 */
export function isDriveRelativePath(value: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" && DRIVE_RELATIVE_PATH.test(value.trim());
}

export function assertNotDriveRelativePath(value: string, platform: NodeJS.Platform = process.platform): void {
  if (!isDriveRelativePath(value, platform)) return;
  throw new Error(
    `WORK_INTELLIGENCE_DB 的值「${value.trim()}」是磁碟相對路徑，反斜線可能被 shell 吃掉了；請改用正斜線，或以引號包住完整絕對路徑。`,
  );
}

export function resolveDatabasePath(raw: string | undefined, options: ResolveDatabasePathOptions): string {
  const platform = options.platform ?? process.platform;
  const path = pathApi(platform);
  const value = raw?.trim();
  if (!value) return options.fallback;
  if (value === ":memory:") return value;
  assertNotDriveRelativePath(value, platform);
  return path.resolve(options.baseDirectory, value);
}

export { SQLITE_SIDE_FILE_SUFFIXES };

/**
 * Appended to the database path: the name a restore keeps the set it moved aside under, then the time and an id
 * (`<db>.replaced-<time>-<id>`, its side files after it).
 */
export const KEPT_SET_MARK = ".replaced-";
/**
 * Appended to a kept set's name while its database file is leaving the database's name and its side files may still be
 * there (`<db>.replaced-<time>-<id>.leaving`); the next restore finishes moving that set.
 */
export const LEAVING_MARK = ".leaving";
/**
 * Appended to the database's name `T(p)` (`databaseName`): the empty SQLite file whose lock guards that name (#659
 * M-r2). Made and opened by SQLite only, never by `fs`, and never removed: its presence means nothing, only a lock on it
 * does (the operating system drops a lock with the process that held it).
 */
export const NAME_LOCK_MARK = ".name-lock";
/**
 * A private staging directory beside a published file (`.wi-<pid>-<uuid>.tmp`, mode 0700): the process that made it
 * builds a file there under a name nobody else knows, and only that process, or a later one once it is gone, removes it.
 */
const STAGING_DIRECTORY = /^\.wi-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;

/** The process id a staging directory's name records, or `undefined` when the name is not a staging directory's. */
export function stagingDirectoryOwner(name: string): number | undefined {
  const match = STAGING_DIRECTORY.exec(name);
  const owner = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(owner) && owner >= 1 ? owner : undefined;
}
/**
 * Appended to the database path: the one staging name restores of earlier versions shared. A restore now builds its
 * copy in a directory of its own, so nothing writes this name; one left by an earlier version is still recognized
 * (`leftoversWithoutDatabase`) and never removed, since nothing can tell whether it is the only copy of a restore.
 */
export const RESTORE_STAGING_MARK = ".restoring";

/** Anything at the path, even a link to nothing; an error other than "not there" counts as something there. */
function somethingAt(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    return (error as { code?: unknown } | null)?.code !== "ENOENT";
  }
}

/**
 * What is left of a database at its name while its file is not there: its side files ("side-files"), or only a set a
 * restore keeps aside or an earlier version's restore left at its staging name ("restore-set"); `undefined` when the
 * file is there or nothing is. The one check for "do not create a database here": SQLite would delete or apply a
 * leftover "-journal" beside a new file, and a new file would take the place those files hold. A restore reads it too:
 * the side files leave with the set.
 */
export function leftoversWithoutDatabase(databasePath: string): "side-files" | "restore-set" | undefined {
  if (databasePath === ":memory:" || somethingAt(databasePath)) return undefined;
  if (SQLITE_SIDE_FILE_SUFFIXES.some((suffix) => somethingAt(`${databasePath}${suffix}`))) return "side-files";
  const name = basename(databasePath);
  let names: string[];
  try {
    names = readdirSync(dirname(databasePath));
  } catch {
    return undefined;
  }
  return names.some(
    (entry) => entry.startsWith(`${name}${KEPT_SET_MARK}`) || entry.startsWith(`${name}${RESTORE_STAGING_MARK}`),
  )
    ? "restore-set"
    : undefined;
}

/**
 * A name this scheme gives to something of another database, so nothing is published at it as a database: a name lock
 * (`.name-lock`), a side file (`-journal`, `-wal`, `-shm`), a kept set or a set leaving (`.replaced-`), an earlier
 * version's restore staging name (`.restoring`).
 */
export function isReservedName(path: string): boolean {
  const name = basename(path);
  return (
    name.endsWith(NAME_LOCK_MARK) ||
    SQLITE_SIDE_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix)) ||
    name.includes(KEPT_SET_MARK) ||
    name.includes(RESTORE_STAGING_MARK)
  );
}

/**
 * Whether a file name is one a backup of some database is written under (`<database stem>-<kind>-<time>.sqlite`,
 * `parseDatabaseBackupFileName` once the stem is known): some split of the name at a "-" leaves a backup name after it.
 * One parse per "-" in the name.
 */
export function isBackupFileName(fileName: string): boolean {
  if (!fileName.endsWith(".sqlite")) return false;
  const stamped = fileName.slice(0, -".sqlite".length);
  for (let dash = stamped.indexOf("-"); dash > 0; dash = stamped.indexOf("-", dash + 1)) {
    if (parseBackupName(stamped.slice(dash + 1)) !== null) return true;
  }
  return false;
}
