import { TestRunner, vi } from "vitest";

/** What a wait outside a test may take: the shorter of the limits Vitest gives a hook and a test. */
const OUTSIDE_A_TEST_MS = 5_000;

/**
 * Waits until `check` passes. The wait may take four fifths of the running test's own time limit, which only ends a
 * hang, so the failure is the one of `check` and not "Test timed out". `vi.waitFor` by itself gives up after 1 s, which
 * a loaded runner outlasts; the lint refuses it in a test.
 */
export function eventually<T>(check: () => T | Promise<T>, { interval = 50 }: { interval?: number } = {}): Promise<T> {
  const limit = TestRunner.getCurrentTest()?.timeout ?? OUTSIDE_A_TEST_MS;
  return vi.waitFor(check, { timeout: limit * 0.8, interval });
}
