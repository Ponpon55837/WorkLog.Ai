import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQueryCache } from "@pinia/colada";
import { useAgentReviewActions } from "../../../apps/web/src/composables/useAgentReviewActions.js";
import { useConfirmStore } from "../../../apps/web/src/stores/confirm.js";
import { queryKeys } from "../../../apps/web/src/stores/query-keys.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

const showToast = vi.hoisted(() => vi.fn());

vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast }) }));

let harness: ReturnType<typeof createStoreHarness>;

function overturnCalls() {
  return harness.calls.filter((call) => call.url.pathname.endsWith("/overturn"));
}

async function overturnConfirmed(run: Promise<void>): Promise<void> {
  await eventually(() => expect(useConfirmStore().pending).not.toBeNull());
  useConfirmStore().settle(true);
  await run;
}

beforeEach(async () => {
  showToast.mockClear();
  await loadCatalog("en-US");
  locale.value = "en-US";
});
afterEach(async () => harness.cleanup());

describe("useAgentReviewActions overturn", () => {
  it("sends the listed verdict's tokens and says when an earlier verdict stands again", async () => {
    harness = createStoreHarness(({ url }) =>
      url.pathname.endsWith("/overturn")
        ? {
            outcome: "agent_review_overturned",
            itemKind: "knowledge",
            standing: { requestId: "r1", verdict: "confirm", decidedAt: "2030-01-01T00:00:00.000Z" },
          }
        : {},
    );
    const { overturn } = useAgentReviewActions();
    await overturnConfirmed(
      overturn("knowledge", "k1", "/work/orchard", { requestId: "r2", knowledgeRevision: "17" }, "archive"),
    );
    expect(overturnCalls().map((call) => call.body)).toEqual([
      { projectRoot: "/work/orchard", expectedRequestId: "r2", expectedKnowledgeRevision: "17" },
    ]);
    expect(showToast).toHaveBeenCalledWith(t("knowledge.overturnedEarlierVerdictStands"));
  });

  it.each(["decision_changed", "knowledge_changed"])(
    "reloads the lists and says the record changed on a %s conflict",
    async (reason) => {
      harness = createStoreHarness(({ url }) =>
        url.pathname.endsWith("/overturn")
          ? jsonResponse(
              { error: "Agent review request could not be applied.", code: "conflict", details: { reason } },
              409,
            )
          : {},
      );
      const { overturn } = useAgentReviewActions();
      await overturnConfirmed(overturn("decision", "d1", "/work/orchard", { requestId: "r1" }));
      expect(showToast).toHaveBeenCalledWith(t("knowledge.overturnRecordChanged"), "danger");
    },
  );

  it.each([
    ["created_knowledge_kept", "knowledge.overturnCreatedKept"],
    ["history_unreadable", "knowledge.overturnHistoryUnreadable"],
  ] as const)("says why the verdict stands: %s", async (reason, message) => {
    harness = createStoreHarness(({ url }) =>
      url.pathname.endsWith("/overturn")
        ? jsonResponse(
            {
              error: "Agent review request could not be applied.",
              code: "conflict",
              details: { reason, knowledgeId: "k2" },
            },
            409,
          )
        : {},
    );
    const { overturn } = useAgentReviewActions();
    const reread = vi.spyOn(useQueryCache(), "invalidateQueries");
    await overturnConfirmed(overturn("decision", "d1", "/work/orchard", { requestId: "r1" }));
    expect(reread).toHaveBeenCalledWith({ key: queryKeys.agentReview.root });
    expect(showToast.mock.calls).toEqual([[t(message), "danger"]]);
  });

  it("keeps the not-Agent-reviewed message for other conflicts", async () => {
    harness = createStoreHarness(({ url }) =>
      url.pathname.endsWith("/overturn")
        ? jsonResponse(
            {
              error: "Agent review request could not be applied.",
              code: "conflict",
              details: { reason: "not_agent_reviewed" },
            },
            409,
          )
        : {},
    );
    const { overturn } = useAgentReviewActions();
    await overturnConfirmed(overturn("candidate", "c1", "/work/orchard", { requestId: "r1" }));
    expect(showToast).toHaveBeenCalledWith(t("knowledge.overturnNotAgentReviewed"), "danger");
  });

  it("reverses a verdict listed without its request, naming none", async () => {
    harness = createStoreHarness(() => ({}));
    const { overturn } = useAgentReviewActions();
    await overturnConfirmed(overturn("decision", "d1", "/work/orchard", { requestId: undefined }));
    expect(overturnCalls().map(({ body }) => body)).toEqual([{ projectRoot: "/work/orchard" }]);
  });

  it("sends nothing for an item whose project is not known", async () => {
    harness = createStoreHarness(() => ({}));
    const { overturn } = useAgentReviewActions();
    await overturn("decision", "d1", undefined, { requestId: "r1" });
    expect(overturnCalls()).toEqual([]);
    expect(showToast).toHaveBeenCalledWith(t("knowledge.couldNotFindTheTracked"), "danger");
  });
});

describe("useAgentReviewActions requestReview", () => {
  const uncheckedFor = (reason: "behind" | "rebuilding" | "newer_version" | "skipped") => ({
    completeness: { state: "pending" as const, projection: "session_paths", reason },
    reason: "Fictional Agent guidance: do not retry.",
  });

  it.each([
    ["behind", "knowledge.agentReviewUncheckedNotReady"],
    ["rebuilding", "knowledge.agentReviewUncheckedNotReady"],
    ["newer_version", "knowledge.agentReviewUncheckedNewerVersion"],
    ["skipped", "knowledge.agentReviewUncheckedSkipped"],
  ] as const)("tells the person about %s in their language, never the Agent's guidance", async (reason, message) => {
    const unchecked = uncheckedFor(reason);
    harness = createStoreHarness(({ method }) =>
      method === "POST" ? { outcome: "agent_review_unchecked", projectId: "p1", unchecked } : {},
    );
    await useAgentReviewActions().requestReview("p1");
    expect(showToast.mock.calls).toEqual([[t(message)]]);
    expect(JSON.stringify(showToast.mock.calls)).not.toContain(unchecked.reason);
  });

  it("adds it to an opened request", async () => {
    harness = createStoreHarness(({ method }) =>
      method === "POST"
        ? {
            outcome: "agent_review_request",
            duplicate: false,
            request: { id: "r1", projectId: "p1" },
            unchecked: uncheckedFor("skipped"),
          }
        : {},
    );
    await useAgentReviewActions().requestReview("p1");
    expect(showToast.mock.calls).toEqual([
      [t("knowledge.agentReviewRequested")],
      [t("knowledge.agentReviewUncheckedSkipped")],
    ]);
  });
});
