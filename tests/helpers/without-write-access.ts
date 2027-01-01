import { chmodSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeTemporaryDirectory } from "./temporary-directory.js";

/*
 * "This user cannot write the file", made on every platform the suites run on (rule W, docs/architecture.md):
 * - Linux and macOS (CI runs as an ordinary user): mode 0444. Opening it for writing is refused (EACCES), and SQLite
 *   falls back to a read-only open without a word.
 * - Windows: Node's chmod 0444 sets the read-only attribute. Opening it for writing is refused, and SQLite's `winOpen`
 *   falls back the same way.
 * - root (a container): root passes every permission check, so the code under test runs under another effective user
 *   (nobody, `process.seteuid`) in this process. The folder is made in /tmp, whose parents that user can reach, and
 *   every other file in it is made 0666, so that user can write those.
 * A program that opened the file before keeps its write access on every platform (permissions are checked when a file
 * is opened): that is how another program holds a write lock on a file this user cannot write.
 */

const RUNS_AS_ROOT = process.getuid?.() === 0;
const NOBODY = 65534;

/** A folder for one case, reachable by the user `withoutWriteAccessTo` runs as. */
export function lockTestFolder(prefix: string): string {
  const made = makeTemporaryDirectory(prefix, RUNS_AS_ROOT ? "/tmp" : tmpdir());
  if (RUNS_AS_ROOT) chmodSync(made, 0o777);
  return made;
}

function setModes(directory: string, readOnly: readonly string[]): void {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isFile()) chmodSync(path, readOnly.includes(path) ? 0o444 : 0o666);
  }
}

/**
 * Runs `run` as a user who can read `files` and cannot write them, and can write every other file of `directory`; an
 * async `run` keeps that user until it settles. Write access to `files` comes back when `run` ends, so the case can
 * check them afterwards the way it would any file: the mode outlives `run` and, unlike the effective user, binds every
 * user but root, so leaving it would make the case's later steps pass as root and fail as anyone else.
 */
export function withoutWriteAccessTo<T>(directory: string, files: readonly string[], run: () => T): T {
  setModes(directory, files);
  const restore = (): void => {
    if (RUNS_AS_ROOT) process.seteuid!(0);
    for (const path of files) if (existsSync(path)) chmodSync(path, 0o666);
  };
  if (RUNS_AS_ROOT) process.seteuid!(NOBODY);
  let result: T;
  try {
    result = run();
  } catch (error) {
    restore();
    throw error;
  }
  if (!(result instanceof Promise)) {
    restore();
    return result;
  }
  return result.finally(restore) as T;
}

/** Removes a case's folder; a file with the read-only attribute cannot be removed on Windows until it is cleared. */
export function removeLockTestFolder(directory: string): void {
  const clear = (folder: string): void => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) clear(path);
      else chmodSync(path, 0o666);
    }
  };
  try {
    clear(directory);
  } catch {
    // Already gone.
  }
  rmSync(directory, { recursive: true, force: true });
}
