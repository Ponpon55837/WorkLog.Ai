// The budget of a test is the sum of the limits of the commands it runs: k × PROCESS_TIMEOUT_MS, k declared with commands(k)
// and checked while the test runs (RT10-M1). The project's own testTimeout is k = 1.
import { describe, expect, it } from "vitest";
import { chargeCommand, spawnBounded } from "../helpers/bounded-process.js";
import { PROCESS_TIMEOUT_MS, commands } from "../helpers/process-limit.js";

const FAST = [process.execPath, ["-e", ""]] as const;

describe("the budget of a test is the sum of its commands' limits", () => {
  it("a test that declares nothing has one command's limit, and a second command is refused, naming the test", () => {
    expect(spawnBounded(...FAST).status).toBe(0);
    expect(() => spawnBounded(...FAST)).toThrow(
      new RegExp(
        `a test that declares nothing.*-e.*brings the command limits to ${2 * PROCESS_TIMEOUT_MS} ms, over the test's ${PROCESS_TIMEOUT_MS} ms`,
      ),
    );
  });

  it("a test that declares k commands may run k, and the (k+1)th is refused", commands(3), () => {
    for (let started = 0; started < 3; started += 1) expect(spawnBounded(...FAST).status).toBe(0);
    expect(() => chargeCommand("git", ["status"], 1)).toThrow(/`git status` brings the command limits to/);
  });

  it("charges each command its own limit: two of 15 s fit in the budget of one command's 30 s, a third does not", () => {
    const half = PROCESS_TIMEOUT_MS / 2;
    expect(spawnBounded(...FAST, { timeoutMs: half }).status).toBe(0);
    expect(spawnBounded(...FAST, { timeoutMs: half }).status).toBe(0);
    expect(() => spawnBounded(...FAST, { timeoutMs: half })).toThrow(/over the test's/);
  });
});
