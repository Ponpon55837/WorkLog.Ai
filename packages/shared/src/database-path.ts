import { lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, posix, resolve, win32 } from "node:path";
import { parseBackupName } from "./backup-name.js";
import { LanguageError } from "./language-error.js";
import { isProcessFrom, OWN_PROCESS_START, UNKNOWN_START } from "./process-start.js";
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
  throw new LanguageError({
    "zh-TW": `WORK_INTELLIGENCE_DB 的值「${value.trim()}」是磁碟相對路徑，反斜線可能被 shell 吃掉了；請改用正斜線，或以引號包住完整絕對路徑。`,
    "en-US": `The WORK_INTELLIGENCE_DB value "${value.trim()}" is a drive-relative path; the shell may have removed its backslashes. Use forward slashes, or put quotation marks around the full absolute path.`,
  });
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
 * A private staging directory beside a published file (`.wi-<pid>-<start>-<uuid>.tmp`, mode 0700): the process that made
 * it builds a file there under a name nobody else knows, and only that process, or a later one once it is gone, removes
 * it. `<start>` (`OWN_PROCESS_START`) tells that process from a later one given the same id; earlier versions left it out.
 */
const STAGING_DIRECTORY = /^\.wi-(\d+)(?:-(\d+))?-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;

declare const databaseNameBrand: unique symbol;

/**
 * A path that has been through T (`databaseName`), the one place that makes one. Storage's name lock (`lockName`), X's
 * scope (`heldNames`, E3) and every open inside X take this type, so a path that skipped T, or was turned into a name
 * twice, does not compile; inside X, files are opened by the name `holdDatabaseName` hands to `run`, the same string
 * `heldNames` keys on, so no other spelling of that path (a linked folder) waits on the X it is under.
 */
export type DatabaseName = string & { readonly [databaseNameBrand]: true };

/** The folder a relative link inside it is read from: `..` leaves the real folder, not the link that leads to it. */
function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

/**
 * T(p), the name a database path stands for: T(p) = p when p is not a symbolic link or nothing is there, else
 * T(resolve(realpath(dirname(p)), readlink(p))); p is resolved first. A closed form of the last component's link chain
 * that does not need the file to exist, so it answers the same while the database file is away from its name, which is
 * when the lock matters (`realpath` of the file would not). A link seen twice is ELOOP. The operating system reads a
 * relative link from the real folder that holds it, so the folder is made real before the link's `..` is taken: by text
 * alone, `linked/work.sqlite -> ../data.sqlite` would name a file beside `linked`, not the one that is opened (#666
 * M-C). Aliases in the folder part of a path whose last component is not a link need nothing here, and cost nothing: the
 * operating system resolves them to the same lock file. A hard link to the database file is not an alias SQLite supports
 * (each name has its own side files). Cost: one lstat for such a path; one lstat, readlink and realpath per link.
 */
export function databaseName(path: string): DatabaseName {
  const seen = new Set<string>();
  let name = resolve(path);
  for (;;) {
    let link: string;
    try {
      if (!lstatSync(name).isSymbolicLink()) return name as DatabaseName;
      link = readlinkSync(name);
    } catch {
      return name as DatabaseName;
    }
    if (seen.has(name)) throw Object.assign(new Error(`Too many symbolic links at ${path}`), { code: "ELOOP" });
    seen.add(name);
    name = resolve(realFolder(dirname(name)), link);
  }
}

/** A staging directory's name for this process (`STAGING_DIRECTORY`); `id` is 32 hexadecimal digits nobody else drew. */
export function stagingDirectoryNameFor(id: string): string {
  const uuid = [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join("-");
  return `.wi-${process.pid}-${OWN_PROCESS_START}-${uuid}.tmp`;
}

/** The process that made a staging directory, from its name; `undefined` when the name is not a staging directory's. */
function stagingDirectoryOwner(name: string): { processId: number; start: number } | undefined {
  const match = STAGING_DIRECTORY.exec(name);
  const processId = Number(match?.[1]);
  return Number.isSafeInteger(processId) && processId >= 1
    ? { processId, start: Number(match?.[2] ?? UNKNOWN_START) }
    : undefined;
}

export function isStagingDirectoryName(name: string): boolean {
  return stagingDirectoryOwner(name) !== undefined;
}

/** Whether this process made the staging directory with this name. */
export function isOwnStagingDirectory(name: string): boolean {
  const owner = stagingDirectoryOwner(name);
  return owner?.processId === process.pid && owner.start === OWN_PROCESS_START;
}

/** Whether the process that made the staging directory with this name still runs; false for any other name. */
export function stagingDirectoryInUse(name: string, isProcessAlive: (processId: number) => boolean): boolean {
  const owner = stagingDirectoryOwner(name);
  return owner !== undefined && isProcessAlive(owner.processId) && isProcessFrom(owner.processId, owner.start);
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
