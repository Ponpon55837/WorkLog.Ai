import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentReviewActions } from "../../../apps/web/src/composables/useAgentReviewActions.js";
import { useAgentReviewStore } from "../../../apps/web/src/stores/agent-review.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { createStoreHarness } from "../helpers/store-harness.js";

const showToast = vi.hoisted(() => vi.fn());
const confirmAction = vi.hoisted(() => vi.fn());
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast }) }));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction }));

let harness: ReturnType<typeof createStoreHarness>;

beforeEach(() => {
  harness = createStoreHarness();
  showToast.mockReset();
  confirmAction.mockReset().mockResolvedValue(true);
});

afterEach(async () => harness.cleanup());

const overturnResult = (rest: object) =>
  vi
    .spyOn(useAgentReviewStore(), "overturn")
    .mockResolvedValue({ outcome: "agent_review_overturned", ...rest } as never);
const run = () => useAgentReviewActions().overturn("knowledge", "k-1", "/orchard", { requestId: "r-1" }, "supersede");

describe("useAgentReviewActions overturn messages", () => {
  it.each([
    [{ reviewedKnowledge: { action: "confirmation_withdrawn" } }, "knowledge.overturnedKnowledgeConfirmationWithdrawn"],
    [{ reviewedKnowledge: { action: "unchanged" } }, "knowledge.overturnedKnowledgeReviewedUnchanged"],
    [
      { reviewedKnowledge: { action: "restored" }, knowledge: { action: "archived" } },
      "knowledge.overturnedKnowledgeRestoredReplacementArchived",
    ],
    [{ reviewedKnowledge: { action: "restored" } }, "knowledge.overturnedKnowledgeRestored"],
    [{ knowledge: { action: "archived" } }, "knowledge.overturnedKnowledgeArchived"],
    [{ knowledge: { action: "unchanged" } }, "knowledge.overturnedKnowledgeUnchanged"],
    [{ knowledge: { action: "missing" } }, "knowledge.overturnedKnowledgeMissing"],
    [{}, "knowledge.overturned"],
  ] as const)("says what overturning did: %j", async (rest, message) => {
    overturnResult(rest);
    await run();
    expect(showToast.mock.calls).toEqual([[t(message)]]);
  });

  it.each([
    [{}, "restored", "knowledge.overturnedKnowledgeRestored", "knowledge.overturnedConventionRestored"],
    [
      { knowledge: { action: "archived" } },
      "convention_limit_reached",
      "knowledge.overturnedKnowledgeRestoredReplacementArchived",
      "knowledge.overturnedConventionLimit",
    ],
    [{}, "needs_review", "knowledge.overturnedKnowledgeRestored", "knowledge.overturnedConventionNeedsReview"],
    [{}, "unreadable", "knowledge.overturnedKnowledgeRestored", "knowledge.overturnedConventionUnreadable"],
    [{}, "text_changed", "knowledge.overturnedKnowledgeRestored", "knowledge.overturnedConventionChanged"],
    [
      { standing: { requestId: "r-0", verdict: "confirm", decidedAt: "" } },
      "restored",
      "knowledge.overturnedEarlierVerdictStands",
      "knowledge.overturnedConventionRestored",
    ],
  ] as const)("adds what became of the convention mark: %j %s", async (rest, convention, message, added) => {
    overturnResult({ reviewedKnowledge: { action: "restored", convention }, ...rest });
    await run();
    expect(showToast.mock.calls).toEqual([[t(added, { message: t(message), limit: 5 })]]);
  });

  it.each([
    ["decision", undefined, "knowledge.overturnDecisionMessage"],
    ["candidate", undefined, "knowledge.overturnCandidateMessage"],
    ["knowledge", undefined, "knowledge.overturnKnowledgeConfirmMessage"],
    ["knowledge", "archive", "knowledge.overturnKnowledgeArchiveMessage"],
    ["knowledge", "supersede", "knowledge.overturnKnowledgeSupersedeMessage"],
  ] as const)(
    "asks about a %s verdict (%s) in its own words, and sends nothing for a no",
    async (kind, verdict, message) => {
      confirmAction.mockResolvedValue(false);
      const write = vi.spyOn(useAgentReviewStore(), "overturn");
      await useAgentReviewActions().overturn(kind, "x", "/orchard", { requestId: "r-1" }, verdict);
      expect(confirmAction.mock.calls[0]![0].message).toBe(t(message));
      expect(write).not.toHaveBeenCalled();
    },
  );

  it("says why nothing was overturned, and why a failed request was not", async () => {
    const write = vi
      .spyOn(useAgentReviewStore(), "overturn")
      .mockResolvedValueOnce({ outcome: "skipped", reason: "Not tracked." } as never)
      .mockResolvedValueOnce({ outcome: "not_found" } as never)
      .mockRejectedValue(new Error("Offline."));
    await run();
    await run();
    await run();
    expect(write).toHaveBeenCalledTimes(3);
    expect(showToast.mock.calls).toEqual([
      ["Not tracked.", "danger"],
      [t("knowledge.overturnNotFound"), "danger"],
      ["Offline.", "danger"],
    ]);
  });
});

describe("useAgentReviewActions requests", () => {
  const create = (result: object) =>
    vi.spyOn(useAgentReviewStore(), "createRequest").mockResolvedValue(result as never);

  it.each([
    [{ outcome: "agent_review_request", duplicate: true }, ["knowledge.agentReviewAlreadyOpen"]],
    [{ outcome: "agent_review_not_needed" }, ["common.trackingIsNotEnabledFor"]],
  ] as const)("says what asking for a review did: %j", async (result, messages) => {
    create(result);
    await useAgentReviewActions().requestReview("p-1");
    expect(showToast.mock.calls).toEqual(messages.map((message) => [t(message)]));
  });

  it("gives the reason a review was not needed, and reports an unknown answer or a throw", async () => {
    const request = create({ outcome: "skipped", reason: "Paused." });
    const { requestReview } = useAgentReviewActions();
    await requestReview("p-1");
    request.mockResolvedValueOnce({ outcome: "project_not_found" } as never).mockRejectedValue(new Error("Offline."));
    await requestReview("p-1");
    await requestReview("p-1");
    expect(showToast.mock.calls).toEqual([
      ["Paused."],
      [t("knowledge.agentReviewCouldNotRequest"), "danger"],
      ["Offline.", "danger"],
    ]);
  });

  it("cancels a request only after a yes and says whether it did", async () => {
    const cancel = vi
      .spyOn(useAgentReviewStore(), "cancelRequest")
      .mockResolvedValueOnce({ outcome: "agent_review_request_cancelled" } as never)
      .mockResolvedValueOnce({ outcome: "not_found" } as never)
      .mockRejectedValue(new Error("Offline."));
    const { cancelRequest } = useAgentReviewActions();
    confirmAction.mockResolvedValueOnce(false);
    await cancelRequest("r-1");
    expect(cancel).not.toHaveBeenCalled();
    await cancelRequest("r-1");
    await cancelRequest("r-1");
    await cancelRequest("r-1");
    expect(showToast.mock.calls).toEqual([
      [t("knowledge.agentReviewCancelled")],
      [t("knowledge.agentReviewCouldNotCancel"), "danger"],
      ["Offline.", "danger"],
    ]);
  });
});
