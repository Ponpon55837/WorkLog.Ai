// A child process a test starts synchronously (spawnSync, execFileSync) blocks the test's own thread, so the test
// runner's timeout cannot fire while it hangs: the job ends cancelled, with no log of which test or which command. These
// two run the command under a time limit and fail with the test's name and the command line.
//
// The limit that fires first must be a command's, not the test's. A test waits for its commands one after the other, so the
// time it may take is the sum of their limits: budget(test) = k × PROCESS_TIMEOUT_MS, with k the number of commands it runs
// (RT10-M1). A test declares its k with `commands(k)` (default 1: the project's testTimeout is PROCESS_TIMEOUT_MS), and
// every bounded command charges its own limit to the running test: a test that spends more than it declared fails, naming
// itself and the command, instead of passing until a slow runner makes it time out with no command in the message.
import { execFileSync, spawnSync } from "node:child_process";
import type { ExecFileSyncOptionsWithStringEncoding, SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { afterEach, beforeEach, expect } from "vitest";
import { PROCESS_TIMEOUT_MS } from "./process-limit.js";

/** What the running test has spent of its budget; a command run outside a test (a hook) is not charged. */
let account: { budget: number; spent: number } | undefined;

beforeEach(({ task }) => {
  account = { budget: task.timeout, spent: 0 };
});

afterEach(() => {
  account = undefined;
});

/**
 * Charge a command of `limit` ms to the running test, and fail when the limits it has started add up to more than the
 * test's own timeout. Called by the helpers below; a command of another kind (an asynchronous probe) charges itself.
 */
export function chargeCommand(command: string, args: string[], limit: number): void {
  if (!account) return;
  account.spent += limit;
  if (account.spent > account.budget)
    throw new Error(
      `${expect.getState().currentTestName ?? "(outside a test)"}: \`${[command, ...args].join(" ")}\` brings the command limits to ${account.spent} ms, over the test's ${account.budget} ms; declare the commands it runs with commands(k) (process-limit.ts)`,
    );
}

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
  chargeCommand(command, args, timeoutMs);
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
  chargeCommand(command, args, timeoutMs);
  try {
    return execFileSync(command, args, { ...options, encoding: "utf8", timeout: timeoutMs });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT") throw timedOut(command, args, timeoutMs);
    throw error;
  }
}
