import { useQueryCache } from "@pinia/colada";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useOutstandingItemsStore } from "../../../apps/web/src/stores/outstanding-items.js";
import { queryKeys } from "../../../apps/web/src/stores/query-keys.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { createStoreHarness } from "../helpers/store-harness.js";

const session = { id: "work", writeRevision: "db.2" };
const LIST = [...queryKeys.sessionDecisions.list, "user", { state: "open" }];

/** What became of a decision is worked out from open items and the Sessions that closed them. */
describe("the list of the user's decisions", () => {
  let harness: ReturnType<typeof createStoreHarness>;
  const current = () => useQueryCache().getEntries({ key: LIST, exact: true })[0]!.when > 0;

  beforeEach(() => {
    harness = createStoreHarness();
    useQueryCache().setQueryData(LIST, { shown: true });
    expect(current()).toBe(true);
  });
  afterEach(() => harness.cleanup());

  it("is read again after an open item was closed", async () => {
    harness.setResponder(() => ({
      outcome: "outstanding_items_updated",
      items: [{ id: "item", version: "2" }],
      updatedItemIds: ["item"],
    }));

    await useOutstandingItemsStore().batchUpdateStatusInChunks({
      items: [{ id: "item", version: "1" }],
      status: "completed",
      expectedStatus: "pending",
    });

    expect(current()).toBe(false);
  });

  it("is read again after a Session was voided", async () => {
    harness.setResponder(() => ({ outcome: "session_void_updated", session }));

    await useSessionsStore().setSessionVoid({ sessionId: "work", voided: true, reason: "Wrong record" });

    expect(current()).toBe(false);
  });

  it("is read again after a summary was rewritten", async () => {
    harness.setResponder(() => ({ outcome: "session_edits_saved", duplicate: false, session }));

    await useSessionsStore().saveSessionEdits({
      sessionId: "work",
      baseVersion: "db.1",
      idempotencyKey: "k",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    });

    expect(current()).toBe(false);
  });

  it("is read again after a Session was deleted for good", async () => {
    harness.setResponder(() => ({ outcome: "session_deleted" }));

    await useSessionsStore().deleteSession("work");

    expect(current()).toBe(false);
  });
});
