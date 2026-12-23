import { afterEach, expect, it } from "vitest";
import { AGENT_ANSWER_CHARACTERS } from "../../../packages/core/src/index.js";
import { measure, openWorld, type OperationCase, type World } from "./harness.js";

/** A recorded size over the limit, and why the receipt is that large. */
export interface KnownExcess {
  measured: number;
  reason: string;
}

/**
 * What a recorded size may be exceeded by before its row fails. The temporary project folder is the one part that
 * differs between machines (its length follows the platform's temporary directory) and an answer repeats it at most a
 * few times; ids, revisions and instants have a fixed width.
 */
const SLACK = 1_000;

/**
 * One test per operation: run every path on its own database and hold the largest receipt to the limit, or to its
 * row in `known`. A row whose operation now fits fails, so the list only shrinks.
 */
export function verifyReceiptBounds(cases: readonly OperationCase[], known: Readonly<Record<string, KnownExcess>>) {
  const worlds: World[] = [];

  afterEach(async () => {
    for (const world of worlds.splice(0)) await world.close();
  });

  for (const { operation, paths } of cases) {
    it(operation, async () => {
      const sizes: Array<{ path: string; size: number }> = [];
      for (const path of paths) {
        const world = await openWorld();
        worlds.push(world);
        const answer = await path.run(world);
        expect(answer.outcome, `${path.name}: ${JSON.stringify(answer.json).slice(0, 500)}`).toBe(path.outcome);
        sizes.push({ path: path.name, size: measure(operation, path.name, answer) });
      }
      const largest = sizes.reduce((left, right) => (right.size > left.size ? right : left));
      const row = known[operation];
      const said = `${operation}, ${largest.path}: ${largest.size} characters`;
      if (!row) {
        expect(largest.size, said).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
        return;
      }
      expect(largest.size, `${said}: within the limit, so remove its row`).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
      expect(largest.size, `${said}: larger than its row records`).toBeLessThanOrEqual(row.measured + SLACK);
    });
  }

  it("lists no operation the cases do not measure", () => {
    const measured = new Set(cases.map((entry) => entry.operation));
    expect(Object.keys(known).filter((operation) => !measured.has(operation))).toEqual([]);
  });
}
