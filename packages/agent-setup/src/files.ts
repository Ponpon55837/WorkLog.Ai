import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join, posix, win32, resolve } from "node:path";
import { SETUP_TEXT } from "./setup-text.js";
import type { ReadFileResult } from "./types.js";

export class FingerprintMismatchError extends Error {
  constructor(readonly path: string) {
    super("fingerprint-mismatch");
    this.name = "FingerprintMismatchError";
  }
}

export class UnsafeReadError extends Error {
  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(`unsafe read: ${path}`, { cause });
  }
}

export const JSON_OBJECT = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export const ABSENT_FINGERPRINT = "absent";

export function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function fingerprintOf(bytes: Buffer | null): string {
  return bytes === null ? ABSENT_FINGERPRINT : sha256(bytes);
}

/** Hash that ignores CRLF/LF differences, so a Windows checkout still matches the committed text. */
export function lineEndingNeutralSha256(value: Buffer): string {
  return sha256(value.toString("utf8").replaceAll("\r\n", "\n"));
}

export function readRegularFile(path: string): ReadFileResult {
  try {
    const stats = lstatSync(path);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      return { bytes: null, mode: 0o600, conflict: (language) => SETUP_TEXT.fileNotRegular[language]({ path }) };
    }
    return { bytes: readFileSync(path), mode: stats.mode & 0o777 };
  } catch (error) {
    if (JSON_OBJECT(error) && error.code === "ENOENT") {
      return { bytes: null, mode: 0o600 };
    }
    return { bytes: null, mode: 0o600, conflict: (language) => SETUP_TEXT.fileUnreadable[language]({ path }) };
  }
}

export function displayPath(path: string, homeDirectory: string, platform: NodeJS.Platform = process.platform): string {
  const flavor = platform === "win32" ? win32 : posix;
  const absoluteHome = flavor.resolve(homeDirectory);
  const absolutePath = flavor.resolve(path);
  const comparable = (value: string): string => (platform === "win32" ? value.toLowerCase() : value);
  if (comparable(absolutePath) === comparable(absoluteHome)) return "~";
  const prefix = absoluteHome.endsWith(flavor.sep) ? absoluteHome : absoluteHome + flavor.sep;
  return comparable(absolutePath).startsWith(comparable(prefix))
    ? "~" + flavor.sep + absolutePath.slice(prefix.length)
    : absolutePath;
}

export function backupPathFor(path: string, before: Buffer, now: Date): string {
  const stamp = now.toISOString().replaceAll(/[-:.]/g, "");
  const root = `${path}.work-intelligence.backup-${stamp}-${sha256(before).slice(0, 8)}`;
  let candidate = root;
  let suffix = 1;
  while (existsSync(candidate)) {
    candidate = `${root}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function readCurrent(path: string): Buffer | null {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error("symbolic link");
    return readFileSync(path);
  } catch (error) {
    if (JSON_OBJECT(error) && error.code === "ENOENT") return null;
    throw new UnsafeReadError(path, error);
  }
}

/**
 * Best-effort fsync of a directory so a just-completed rename or link survives a power loss. Windows cannot open a
 * directory and other platforms may refuse, in which case the file itself is already durable.
 */
export function syncDirectory(directory: string): void {
  if (process.platform === "win32") return;
  try {
    const descriptor = openSync(directory, "r");
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  } catch {
    // Directory sync is an optimisation of durability, never a reason to fail the write.
  }
}

/** Creates `path` exclusively and fsyncs it, so a rename of it never publishes bytes that are still in the page cache. */
function writeSyncedFile(path: string, bytes: Buffer, mode: number): void {
  const descriptor = openSync(path, "wx", mode);
  try {
    let offset = 0;
    while (offset < bytes.length) offset += writeSync(descriptor, bytes, offset);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** Errors a Windows file lock raises while an antivirus scanner or the search indexer briefly holds a file. */
// A file lock refuses a rename only for a moment, so these are retried.
const RENAME_RETRYABLE_CODES: ReadonlySet<string> = new Set(["EBUSY", "EPERM", "EACCES"]);
const RENAME_RETRY_DELAYS_MS: readonly number[] = [50, 100, 200, 400];

function renameWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const delay = RENAME_RETRY_DELAYS_MS[attempt];
      const { code } = (error ?? {}) as { code?: unknown };
      if (delay === undefined || typeof code !== "string" || !RENAME_RETRYABLE_CODES.has(code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
}

function modeOf(path: string): number | undefined {
  try {
    return lstatSync(path).mode & 0o777;
  } catch (error) {
    if (JSON_OBJECT(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * A file that exists keeps the permissions it has now; `mode` is for one that does not.
 *
 * Narrows the check-to-rename window but cannot close it: neither POSIX nor Windows offers a compare-and-swap rename
 * (ADR-14).
 */
export function writeAtomically(path: string, bytes: Buffer, mode: number, expectedFingerprint?: string): void {
  const temporaryPath = `${path}.work-intelligence.tmp-${randomUUID()}`;
  try {
    const currentMode = modeOf(path);
    writeSyncedFile(temporaryPath, bytes, currentMode ?? mode);
    // The umask trims the mode a file is created with.
    if (currentMode !== undefined) chmodSync(temporaryPath, currentMode);
    if (expectedFingerprint !== undefined && fingerprintOf(readCurrent(path)) !== expectedFingerprint) {
      throw new FingerprintMismatchError(path);
    }
    renameWithRetry(temporaryPath, path);
  } catch (error) {
    try {
      rmSync(temporaryPath, { force: true });
    } catch {
      // Keep the original failure; temporary-file cleanup is best effort.
    }
    throw error;
  }
  syncDirectory(dirname(path));
}

export function removeAtomically(path: string, expectedFingerprint: string): void {
  if (fingerprintOf(readCurrent(path)) !== expectedFingerprint) throw new FingerprintMismatchError(path);
  if (existsSync(path)) unlinkSync(path);
  syncDirectory(dirname(path));
}

export function writeExclusiveAtomically(path: string, bytes: Buffer): void {
  const temporaryPath = `${path}.work-intelligence.tmp-${randomUUID()}`;
  let linked = false;
  try {
    writeSyncedFile(temporaryPath, bytes, 0o600);
    linkSync(temporaryPath, path);
    linked = true;
    unlinkSync(temporaryPath);
  } catch (error) {
    try {
      rmSync(temporaryPath, { force: true });
      if (linked) rmSync(path, { force: true });
    } catch {
      // Keep the original failure; temporary-file cleanup is best effort.
    }
    throw error;
  }
  syncDirectory(dirname(path));
}

/** Windows `access` ignores ACLs, so there the only answer is to create something and take it away again. */
function probeCreate(folder: string, asFolder: boolean): void {
  const probe = join(folder, `.work-intelligence.probe-${randomUUID()}`);
  if (asFolder) {
    mkdirSync(probe);
    rmdirSync(probe);
  } else {
    closeSync(openSync(probe, "wx"));
    rmSync(probe, { force: true });
  }
}

/** A link that leads nowhere is something that is there, which `existsSync` denies. */
function isPresent(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * writable(folder) <=> the closest thing that exists on the way to it, itself included, is a folder that can be written.
 * When it is not, that thing is what stands in the way.
 */
export function folderBlockingWrites(folder: string): string | undefined {
  let existing = folder;
  while (!isPresent(existing) && dirname(existing) !== existing) existing = dirname(existing);
  try {
    if (!statSync(existing).isDirectory()) return existing;
    if (process.platform === "win32") probeCreate(existing, existing !== folder);
    else accessSync(existing, constants.W_OK | constants.X_OK);
    return undefined;
  } catch {
    return existing;
  }
}

export function ensureDirectory(path: string, createdDirectories: Set<string>): void {
  const missing: string[] = [];
  let current = path;
  while (!existsSync(current)) {
    missing.unshift(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  mkdirSync(path, { recursive: true });
  for (const directory of missing) createdDirectories.add(directory);
}

/** Windows paths compare case-insensitively; everything else byte for byte. */
export function comparablePath(path: string): string {
  const absolute = resolve(path);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}
