import { afterEach, expect, it } from "vitest";
import { AGENT_ANSWER_CHARACTERS } from "../../../packages/core/src/index.js";
import { measure, openWorld, type OperationCase, type World } from "./harness.js";

/** One test per operation: run every path on its own database and hold the largest receipt to the limit. */
export function verifyReceiptBounds(cases: readonly OperationCase[]) {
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
      expect(largest.size, `${operation}, ${largest.path}: ${largest.size} characters`).toBeLessThanOrEqual(
        AGENT_ANSWER_CHARACTERS,
      );
    });
  }
}
