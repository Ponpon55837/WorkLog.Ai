import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KnowledgeService } from "../../packages/storage/src/knowledge-service.js";
import { refusal } from "../../packages/storage/src/policy-helper.js";
import { buildProjections } from "../helpers/build-projections.js";
import { openWorld } from "./write-receipt-bounds/harness.js";

// complete: true closes the request exactly when no verdict of that submission can be sent again after a read.

type World = Awaited<ReturnType<typeof openWorld>>;
type Item = { id: string; seen: string };

const SUBMIT = "work_submit_agent_review_verdicts";

let world: World;
let requestId: string;
let items: Item[];

function run(sql: string, ...values: string[]): void {
  (world.store as unknown as { db: DatabaseSync }).db.prepare(sql).run(...values);
}

async function submit(idempotencyKey: string, verdicts: object[]) {
  const { json } = await world.call(SUBMIT, { requestId, idempotencyKey, complete: true, verdicts });
  return json as { request: { status: string; openCount: number }; results: Record<string, number[]> };
}

function confirm(item: Item, change: object = {}): object {
  const { id: itemId, seen } = item;
  return { itemKind: "decision", itemId, seen, verdict: "confirm", reason: "The code shows it.", ...change };
}

beforeEach(async () => {
  world = await openWorld("Synthetic");
  for (const key of ["one", "two"])
    world.seedSession(key, {
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: `Decision ${key}`, origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
  buildProjections(world.store);
  const review = world.store.requestAgentReview({ projectRoot: world.root });
  if (review.outcome !== "agent_review_request") throw new Error(review.outcome);
  requestId = review.request.id;
  const { json } = await world.call("work_get_agent_review_context", { requestId });
  items = json.items as Item[];
});

afterEach(async () => {
  vi.restoreAllMocks();
  await world.close();
});

describe("complete: true with a verdict that can be sent again", () => {
  it.each([
    ["not_read", () => confirm(items[0]!, { seen: "earlier" })],
    [
      "knowledge_rejected",
      () => {
        vi.spyOn(KnowledgeService.prototype, "recordKnowledge").mockReturnValue(
          refusal({ projectStatus: "tracked", reason: "Recording is off." }, { projectRoot: world.root }),
        );
        return confirm(items[0]!, {
          verdict: "promote",
          knowledge: { title: "Prune in winter", body: "Only then." },
        });
      },
    ],
  ])("keeps the request open for %s, and what was applied applied", async (outcome, refusedVerdict) => {
    const refused = refusedVerdict() as { itemId: string };
    const other = items.find(({ id }) => id !== refused.itemId)!;
    const verdicts = [refused, confirm(other)];

    const first = await submit("a", verdicts);
    expect(first.results).toEqual({ [outcome]: [0], applied: [1] });
    expect(first.request).toMatchObject({ status: "processing", openCount: 1 });
    expect(first).not.toHaveProperty("completion");
    expect(await submit("a", verdicts)).toEqual({ ...first, duplicate: true });

    const again = items.find(({ id }) => id === refused.itemId)!;
    const second = await submit("b", [confirm(again, { verdict: "reject" })]);
    expect(second.results).toEqual({ applied: [0] });
    expect(second.request).toMatchObject({ status: "completed", openCount: 0 });
  });
});

describe("complete: true with no such verdict", () => {
  it.each([
    ["applied", () => confirm(items[0]!)],
    ["not_in_request", () => confirm(items[0]!, { itemId: "another" })],
    [
      "skipped_stale",
      () => {
        run("UPDATE session_decisions SET text = text || '!' WHERE id = ?", items[0]!.id);
        return confirm(items[0]!);
      },
    ],
    [
      "skipped_reviewed",
      () => {
        run("UPDATE session_decisions SET review_status = 'confirmed' WHERE id = ?", items[0]!.id);
        return confirm(items[0]!);
      },
    ],
  ])("closes the request after %s, with an item left open", async (outcome, verdict) => {
    const answer = await submit("a", [verdict()]);
    expect(answer.results).toEqual({ [outcome]: [0] });
    expect(answer.request.status).toBe("completed");
    expect(answer.request.openCount).toBeGreaterThan(0);
  });

  it("closes the request without a verdict", async () => {
    expect((await submit("a", [])).request).toMatchObject({ status: "completed", openCount: 2 });
  });
});
