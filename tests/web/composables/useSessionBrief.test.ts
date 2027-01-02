import { afterEach, describe, expect, it } from "vitest";
import { ref } from "vue";
import { useSessionBrief } from "../../../apps/web/src/composables/useSessionBrief.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { mountComposable } from "../helpers/mount-composable.js";
import { eventually } from "../../helpers/eventually.js";

let harness: ReturnType<typeof createStoreHarness>;
let unmount: (() => void) | undefined;

afterEach(async () => {
  unmount?.();
  await harness.cleanup();
});

function brief(id: string) {
  const sessionId = ref(id);
  const component = mountComposable(() => useSessionBrief(() => sessionId.value));
  unmount = component.unmount;
  return { sessionId, ...component.result };
}

describe("useSessionBrief", () => {
  it("reads nothing without an id, and only ever shows the Session asked for now", async () => {
    harness = createStoreHarness(({ url, signal }) => {
      if (url.pathname.endsWith("/slow"))
        return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
      return { session: { id: url.pathname.split("/").at(-1) } };
    });
    const { sessionId, session, detail, failed } = brief("");
    expect(harness.calls).toHaveLength(0);
    sessionId.value = "slow";
    await eventually(() => expect(harness.calls).toHaveLength(1));
    sessionId.value = "s-2";
    await eventually(() => expect(session.value?.id).toBe("s-2"));
    expect(harness.calls[0]!.signal?.aborted).toBe(true);
    expect([detail.value?.session.id, failed.value]).toEqual(["s-2", false]);
  });

  it("says a read failed", async () => {
    harness = createStoreHarness(() => jsonResponse({ error: "gone" }, 404));
    const { session, failed } = brief("s-1");
    await eventually(() => expect(failed.value).toBe(true));
    expect(session.value).toBeUndefined();
  });
});
