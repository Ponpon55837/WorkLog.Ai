// Reproduction of #660, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { fixture, at } from "../../helpers/repro-fixture.js";

function finalizeInput(root: string, key: string, summary: string, status: "passed" | "in_progress" = "passed") {
  return {
    projectRoot: root,
    idempotencyKey: key,
    title: `Session for ${summary}`,
    summary,
    completedAt: at(1),
    workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/a.ts"],
    verification: { status },
  };
}

describe("#660", () => {
  it("#660: a key already held by another project is a conflict that discloses nothing and writes nothing", () => {
    const f = fixture();
    const first = f.project("first");
    const second = f.project("second");
    const secret = "First project secret summary.";
    const own = f.store.finalizeSession(finalizeInput(first.root, "shared-key", secret));
    if (own.outcome !== "finalized") throw new Error("Could not finalize the first project's Session.");

    // Same summary: must not come back as a duplicate of the other project's Session.
    const sameSummary = f.store.finalizeSession(finalizeInput(second.root, "shared-key", secret));
    expect(sameSummary.outcome).toBe("idempotency_conflict");
    // Different summary: the conflict must not carry the other project's Session id or summary.
    const otherSummary = f.store.finalizeSession(finalizeInput(second.root, "shared-key", "Second project summary."));
    expect(otherSummary.outcome).toBe("idempotency_conflict");
    const text = JSON.stringify([sameSummary, otherSummary]);
    expect(text).not.toContain(own.session.id);
    expect(text).not.toContain(secret);
    expect(text).not.toContain(first.id);

    // A start record of the first project is never rewritten by the second project's closing call.
    const start = f.store.finalizeSession(finalizeInput(first.root, "start-key", "First start.", "in_progress"));
    if (start.outcome !== "finalized") throw new Error("Could not write the start record.");
    const closing = f.store.finalizeSession(finalizeInput(second.root, "start-key", "Second closing."));
    expect(closing.outcome).toBe("idempotency_conflict");
    const stored = f.store.getSessionById(start.session.id);
    expect(stored?.summary).toBe("First start.");
    expect(stored?.verification?.status).toBe("in_progress");
  });
});
