import { useQueryCache } from "@pinia/colada";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { queryKeys } from "../../../apps/web/src/stores/query-keys.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { createStoreHarness } from "../helpers/store-harness.js";

const session = { id: "closer", writeRevision: "db.2" };
const ELSEWHERE = [
  [...queryKeys.sessions.detail, "source"],
  [...queryKeys.outstandingItems.list, "completed"],
];

/** What a closed item says of its closer is read from the closer, so changing the closer makes these old. */
describe("the pages that name a Session as what closed an item", () => {
  let harness: ReturnType<typeof createStoreHarness>;
  beforeEach(() => {
    harness = createStoreHarness(({ method }) =>
      method === "DELETE"
        ? { outcome: "session_deleted" }
        : { outcome: "session_edits_saved", duplicate: false, session },
    );
    for (const key of ELSEWHERE) useQueryCache().setQueryData(key, { shown: true });
  });
  afterEach(() => harness.cleanup());

  const current = () => ELSEWHERE.map((key) => useQueryCache().getEntries({ key, exact: true })[0]!.when > 0);

  it("are read again after its verification was corrected", async () => {
    expect(current()).toEqual([true, true]);

    await useSessionsStore().saveSessionEdits({
      sessionId: "closer",
      baseVersion: "db.1",
      idempotencyKey: "k",
      verification: { status: "passed" },
    });

    expect(current()).toEqual([false, false]);
  });

  it("are read again after it was voided", async () => {
    harness.setResponder(() => ({ outcome: "session_void_updated", session }));

    await useSessionsStore().setSessionVoid({ sessionId: "closer", voided: true, reason: "Wrong record" });

    expect(current()).toEqual([false, false]);
  });

  it("are read again after it was deleted", async () => {
    await useSessionsStore().deleteSession("closer");

    expect(current()).toEqual([false, false]);
  });
});
