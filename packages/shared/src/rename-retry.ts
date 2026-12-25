import { renameSync } from "node:fs";
import { rename } from "node:fs/promises";

/** Errors a Windows file lock raises while an antivirus scanner or the search indexer briefly holds a file. */
const RETRYABLE_CODES: ReadonlySet<string> = new Set(["EBUSY", "EPERM", "EACCES"]);
const RETRY_DELAYS_MS: readonly number[] = [50, 100, 200, 400];

export function isFileLockError(error: unknown): boolean {
  const { code } = (error ?? {}) as { code?: unknown };
  return typeof code === "string" && RETRYABLE_CODES.has(code);
}

/** The wait blocks the thread for up to 750 ms in all. */
export function renameSyncWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !isFileLockError(error)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
}

export interface RenameRetryOptions {
  readonly rename?: (from: string, to: string) => Promise<void>;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly delays?: readonly number[];
}

export async function renameWithRetry(from: string, to: string, options: RenameRetryOptions = {}): Promise<void> {
  const {
    rename: move = rename,
    sleep = (milliseconds) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)),
    delays = RETRY_DELAYS_MS,
  } = options;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await move(from, to);
      return;
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || !isFileLockError(error)) throw error;
      await sleep(delay);
    }
  }
}
