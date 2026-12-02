// Reproduction of #661, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { at, fixture } from "../../helpers/repro-fixture.js";

describe("#661", () => {
  it("#661: a reworded summary keeps the decision a person already confirmed", () => {
    const f = fixture();
    const owner = f.project("decisions");
    const finalized = f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: "decisions-1",
      title: "Session with two decisions",
      summary: "Two autonomous decisions.",
      completedAt: at(1),
      workSummary: {
        outcomes: ["Outcome"],
        scope: ["src"],
        decisions: [
          { text: "Cache the parsed schema per process.", origin: "agent_autonomous" },
          { text: "Keep the retry budget at three attempts.", origin: "agent_autonomous" },
        ],
        verification: [],
        nextSteps: [],
      },
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    });
    if (finalized.outcome !== "finalized") throw new Error("Could not finalize the Session.");
    const original = f.db
      .prepare("SELECT id FROM session_decisions WHERE session_id = ? AND position = 0")
      .get(finalized.session.id) as { id: string };
    const reviewed = f.store.reviewSessionDecision({
      decisionId: original.id,
      projectRoot: owner.root,
      reviewStatus: "confirmed",
    });
    if (reviewed.outcome !== "session_decision_reviewed") throw new Error("Could not confirm the decision.");

    const updated = f.store.updateSessionWorkSummary(
      {
        sessionId: finalized.session.id,
        idempotencyKey: "decisions-1-reword",
        mode: "patch",
        workSummary: {
          decisions: [
            { text: "Cache the parsed schema once per process start.", origin: "agent_autonomous" },
            { text: "Keep the retry budget at three attempts.", origin: "agent_autonomous" },
          ],
        },
      },
      "agent",
    );
    if (updated.outcome !== "work_summary_updated") throw new Error("Could not update the work summary.");

    const kept = f.db
      .prepare("SELECT review_status, reviewed_by FROM session_decisions WHERE id = ?")
      .get(original.id) as { review_status: string; reviewed_by: string } | undefined;
    expect(kept).toEqual({ review_status: "confirmed", reviewed_by: "user" });
  });
});
