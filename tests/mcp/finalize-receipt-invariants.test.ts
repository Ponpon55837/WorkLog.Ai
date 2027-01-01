import { describe, expect, it } from "vitest";
import type { NextStepsLack, OutstandingItemRejectionCode } from "../../packages/core/src/index.js";
import { trackPostToolUse } from "../../apps/mcp/src/codex-finalize-reminder-core.js";
import { FINALIZE_RECEIPT_BUDGET, toFinalizeReceipt } from "../../apps/mcp/src/finalize-receipt.js";
import { isFinalizedPayload } from "../../apps/mcp/src/finalize-reminder-core.js";

// Two invariants of the finalize receipt, checked over seeded random results:
// - conservation: for every list, items shown + omitted = the store's total (greedy longest prefix drops nothing);
// - every rejection code the store can give for an outstanding item has a row, so none is silently dropped.
// And the consumers: a receipt whose id is left out (idOmitted) still counts as finalized for both reminder hooks.

// both_lists and a `NextStepsLack` are rejected before writing, so a finalized result never carries them.
const CODES: Array<Exclude<OutstandingItemRejectionCode, "both_lists" | NextStepsLack>> = [
  "not_found",
  "other_project",
  "already_completed",
  "already_not_needed",
  "reopened",
  "source_voided",
  "held_by_cleanup",
  "not_earlier",
];

function seeded(seed: number) {
  let state = seed;
  const next = () => (state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  return { pick: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p };
}

function randomResult(pick: (n: number) => number, chance: (p: number) => boolean) {
  const wideId = (prefix: string, i: number) => `${prefix}-${i}`.padEnd(pick(70) + 3, "z");
  const resolvedIds = Array.from({ length: pick(60) }, (_, i) => wideId("r", i));
  const reasons = resolvedIds.map((id, i) => {
    const code = CODES[i % CODES.length]!;
    return {
      id,
      list: "resolvedOutstandingItemIds" as const,
      code,
      ...(code === "held_by_cleanup" ? { requestId: wideId("q", i) } : {}),
    };
  });
  const pointers = (k: number) => ({
    items: Array.from({ length: k }, (_, i) => ({
      id: wideId("p", i),
      sourceSessionId: wideId("s", i),
      text: "t",
      ...(chance(0.3) ? { possiblyDone: true } : {}),
    })),
    omitted: pick(5),
    completeness: { state: chance(0.5) ? "complete" : "partial" },
  });
  const unreported = pick(30);
  const reviewed = pick(30);
  const result = {
    outcome: "finalized",
    duplicate: false,
    session: {
      id: "x".padEnd(pick(80) + 1, "x"),
      executionStatus: "completed",
      completedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      changedFiles: [],
      verification: { status: "passed" },
    },
    outstandingItemWarnings: { unresolvedIds: resolvedIds, unsupersededIds: [], message: "", reasons },
    relatedOutstandingItems: pointers(pick(40)),
    continuedOutstandingItems: pointers(pick(40)),
    knowledgeToReview: Array.from({ length: reviewed }, (_, i) => ({ id: wideId("k", i), title: "", path: "" })),
    knowledgeToReviewTotal: reviewed + pick(10),
    unreportedKnowledge: {
      items: Array.from({ length: unreported }, (_, i) => ({ id: wideId("u", i), title: "" })),
      total: unreported + pick(10),
    },
    nextStepsWarnings: {
      items: Array.from({ length: pick(20) }, (_, i) => ({ index: i, category: "ci_running", text: "" })),
      message: "",
    },
  };
  const totals: Record<string, number> = {
    unresolved: resolvedIds.length,
    related: result.relatedOutstandingItems.items.length + result.relatedOutstandingItems.omitted,
    continued: result.continuedOutstandingItems.items.length + result.continuedOutstandingItems.omitted,
    knowledgeToReview: result.knowledgeToReviewTotal,
    unreportedKnowledge: result.unreportedKnowledge.total,
    nextStepsFlags: result.nextStepsWarnings.items.length,
  };
  return { input: { resolvedOutstandingItemIds: resolvedIds }, result, totals };
}

describe("finalize receipt invariants", () => {
  it("shows plus omits exactly every list entry, within the budget, at every room", () => {
    const { pick, chance } = seeded(7);
    let cutMidway = 0;
    for (let trial = 0; trial < 2000; trial += 1) {
      const { input, result, totals } = randomResult(pick, chance);
      const receipt = toFinalizeReceipt(input as never, result as never, {}) as Record<
        string,
        { items?: unknown[]; omitted?: number } | undefined
      >;
      for (const [key, total] of Object.entries(totals)) {
        const list = receipt[key];
        const shown = list?.items?.length ?? 0;
        const omitted = list?.omitted ?? 0;
        expect({ trial, key, count: shown + omitted }).toEqual({ trial, key, count: total });
        if (shown > 0 && omitted > 0) cutMidway += 1;
      }
      expect(JSON.stringify(receipt).length).toBeLessThanOrEqual(FINALIZE_RECEIPT_BUDGET);
    }
    // The check is not vacuous: many lists were cut part-way by the room left.
    expect(cutMidway).toBeGreaterThan(100);
  });

  it("shows every outstanding-item rejection code as an item with its code when there is room", () => {
    for (const code of CODES) {
      const { pick, chance } = seeded(3);
      const { result } = randomResult(pick, chance);
      const id = "item-1";
      result.session.id = "s-1";
      result.outstandingItemWarnings = {
        unresolvedIds: [id],
        unsupersededIds: [],
        message: "",
        reasons: [
          {
            id,
            list: "resolvedOutstandingItemIds",
            code,
            ...(code === "held_by_cleanup" ? { requestId: "req-1" } : {}),
          },
        ],
      };
      result.relatedOutstandingItems = { items: [], omitted: 0, completeness: { state: "complete" } };
      result.continuedOutstandingItems = { items: [], omitted: 0, completeness: { state: "complete" } };
      result.knowledgeToReview = [];
      result.knowledgeToReviewTotal = 0;
      result.unreportedKnowledge = { items: [], total: 0 };
      result.nextStepsWarnings = { items: [], message: "" };
      const receipt = toFinalizeReceipt({ resolvedOutstandingItemIds: [id] } as never, result as never, {}) as {
        unresolved?: { items?: Array<{ code?: string }>; omitted?: number };
      };
      expect({
        code,
        items: receipt.unresolved?.items?.map((item) => item.code),
        omitted: receipt.unresolved?.omitted ?? 0,
      }).toEqual({
        code,
        items: [code],
        omitted: 0,
      });
    }
  });

  it("counts a finalized receipt whose id is left out as finalized in both reminder hooks", async () => {
    const { pick, chance } = seeded(11);
    const { input, result } = randomResult(pick, chance);
    result.session.id = "w".repeat(91);
    const receipt = toFinalizeReceipt(input as never, result as never, {}) as { session: { idOmitted?: string } };
    expect(receipt.session.idOmitted).toBe("too_wide");
    const text = JSON.stringify(receipt);
    expect(isFinalizedPayload(text)).toBe(true);

    const removed: string[] = [];
    await trackPostToolUse(
      {
        session_id: "codex-wide",
        cwd: "/tracked",
        tool_name: "mcp__work_intelligence__work_finalize_session",
        tool_input: {},
        tool_response: {
          content: [{ type: "text", text }],
          structuredContent: { ...receipt, outcome: "finalized", sessionId: null },
        },
      } as never,
      {
        isTrackedWorkspace: async () => true,
        markerPaths: () => ({ dirty: "dirty", reminded: "reminded", segment: "segment", preDenied: "preDenied" }),
        removeMarker: (path: string) => removed.push(path),
        markerExists: () => true,
        createMarker: () => true,
        hasTrackedFiles: async () => true,
      } as never,
    );
    expect(removed.sort()).toEqual(["dirty", "preDenied", "reminded", "segment"]);
  });
});
