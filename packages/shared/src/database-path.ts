import { lstatSync, readdirSync } from "node:fs";
import { basename, dirname, posix, win32 } from "node:path";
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

/** Appended to the database path: the name a restore keeps an unreadable set under, then the time and an id. */
export const KEPT_SET_MARK = ".replaced-";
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
