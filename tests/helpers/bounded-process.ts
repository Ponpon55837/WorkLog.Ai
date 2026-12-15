// A child process a test starts synchronously (spawnSync, execFileSync) blocks the test's own thread, so the test
// runner's timeout cannot fire while it hangs: the job ends cancelled, with no log of which test or which command. These
// two run the command under a time limit and fail with the test's name and the command line.
import { execFileSync, spawnSync } from "node:child_process";
import type { ExecFileSyncOptionsWithStringEncoding, SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { expect } from "vitest";

/** The longest a command of a test may take; the slowest of them takes well under a second. */
export const PROCESS_TIMEOUT_MS = 30_000;

const timedOut = (command: string, args: string[], limit: number) =>
  new Error(
    `${expect.getState().currentTestName ?? "(outside a test)"}: \`${[command, ...args].join(" ")}\` did not finish within ${limit} ms`,
  );

/** `spawnSync` with text output; a command that does not finish in `timeoutMs` throws an error naming the test and it. */
export function spawnBounded(
  command: string,
  args: string[],
  {
    timeoutMs = PROCESS_TIMEOUT_MS,
    ...options
  }: Omit<SpawnSyncOptionsWithStringEncoding, "encoding" | "timeout"> & {
    timeoutMs?: number;
  } = {},
) {
  const result = spawnSync(command, args, { ...options, encoding: "utf8", timeout: timeoutMs });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT")
    throw timedOut(command, args, timeoutMs);
  return result;
}

/** `execFileSync` with text output, under the same limit. */
export function execBounded(
  command: string,
  args: string[],
  {
    timeoutMs = PROCESS_TIMEOUT_MS,
    ...options
  }: Omit<ExecFileSyncOptionsWithStringEncoding, "encoding" | "timeout"> & { timeoutMs?: number } = {},
) {
  try {
    return execFileSync(command, args, { ...options, encoding: "utf8", timeout: timeoutMs });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT") throw timedOut(command, args, timeoutMs);
    throw error;
  }
}
