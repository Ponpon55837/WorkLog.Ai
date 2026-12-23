import type { DatabaseSync } from "node:sqlite";
import { afterEach, expect } from "vitest";
import type { ReceiptSurroundings } from "../../../apps/mcp/src/receipt-blocks.js";
import { textResult } from "../../../apps/mcp/src/result.js";
import { SENSITIVE_DATA_KINDS } from "../../../packages/core/src/index.js";
import { openWorld, wide, type Answer, type World } from "./harness.js";

// Shared by the tests that hold each outcome of an operation to its own static bound: the worlds, the measure, and the
// widest values the parts of a receipt take.

export type Any = Record<string, any>;

/** An imported text of 30,000 escapes: 180,002 characters of JSON. */
export const IMPORTED = wide(30_000);
/** An id only an import can bring: 200 units, 1,202 characters of JSON. */
export const WIDE_ID = wide(200);
/** The widest id a receipt holds: 66 characters of JSON. */
export const FULL_ID = "i".repeat(64);
export const AT = "2026-06-01T08:00:00.000Z";
export const MOST = 9_999_999;

export const SERVER = {
  restartRequired: false,
  monitoringAvailable: false,
  updateAvailable: false,
  launcher: { version: MOST, restartRequired: false },
};
export const AROUND: ReceiptSurroundings = { server: SERVER, matchingProjects: MOST };
export const EVERY_KIND = {
  total: MOST,
  byKind: Object.fromEntries(SENSITIVE_DATA_KINDS.map((kind) => [kind, MOST])),
};
export const SKIPPED = {
  outcome: "skipped",
  sessionId: WIDE_ID,
  projectStatus: "unregistered",
  reason: IMPORTED,
  cause: "worktree_not_followed",
} as any;
export const SKIPPED_RECEIPT = {
  outcome: "skipped",
  projectStatus: "unregistered",
  matchingProjects: MOST,
  cause: "worktree_not_followed",
  server: SERVER,
};

export const database = (world: World) => (world.store as unknown as { db: DatabaseSync }).db;

export function outcomeBounds<Operation extends string>(
  bounds: Readonly<Record<Operation, Readonly<Record<string, number>>>>,
) {
  const worlds: World[] = [];
  /** The largest answer of each outcome the file measured. */
  const largest: Record<string, number> = {};
  afterEach(async () => {
    for (const world of worlds.splice(0)) await world.close();
  });

  const hold = (operation: Operation, answer: Pick<Answer, "text" | "structured" | "outcome">) => {
    const bound = bounds[operation][answer.outcome];
    expect(bound, `${operation}: ${answer.outcome} has a shape`).toBeTypeOf("number");
    const size = Math.max(answer.text, answer.structured);
    expect(size, `${operation}, ${answer.outcome}`).toBeLessThanOrEqual(bound!);
    const key = `${operation} ${answer.outcome}`;
    largest[key] = Math.max(largest[key] ?? 0, size);
  };

  return {
    largest,
    async opened(): Promise<World> {
      const world = await openWorld();
      worlds.push(world);
      return world;
    },
    /** Calls through the dispatcher and holds the answer to the bound of its outcome. */
    async call(world: World, operation: Operation, args: Any): Promise<Any> {
      const answer = await world.call(operation, args);
      hold(operation, answer);
      return answer.json as Any;
    },
    /** Holds a receipt made from values no store writes, in both channels. */
    made(operation: Operation, receipt: Any): Any {
      const response = textResult(receipt) as { content: Array<{ text: string }>; structuredContent?: unknown };
      hold(operation, {
        outcome: String(receipt.outcome),
        text: response.content[0]!.text.length,
        structured: response.structuredContent ? JSON.stringify(response.structuredContent).length : 0,
      });
      return receipt;
    },
  };
}
