// The time a command of a test may take, and the budget of a test that runs several (RT9-M1, RT10-M1). No import of the
// test runner, so a vitest config can read it: the configs set their testTimeout from the same constant the commands are
// limited by. bounded-process.ts charges each command's limit to the running test and fails a test that outspends this.

/** The longest a command of a test may take; the slowest of them takes well under a second. */
export const PROCESS_TIMEOUT_MS = 30_000;

/**
 * The options of a test that runs `k` commands one after the other: its budget is the sum of their limits,
 * `k × PROCESS_TIMEOUT_MS`. A test declares no more than it runs; bounded-process.ts counts what it does run.
 */
export const commands = (k: number): { timeout: number } => ({ timeout: k * PROCESS_TIMEOUT_MS });
