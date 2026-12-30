import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { openBesideList, watchListPreview } from "../../../apps/web/src/composables/list-preview.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { mountComposable } from "../helpers/mount-composable.js";
import { openSession, sessionDetailResponder } from "../helpers/open-session.js";
import { FakeElement, stubWindow } from "../helpers/fake-window.js";

let harness: ReturnType<typeof createStoreHarness>;
let unmount: (() => void) | undefined;

function setup(options: { wide?: boolean; search?: string } = {}) {
  harness = createStoreHarness(sessionDetailResponder);
  const dom = stubWindow(options);
  const sessions = useSessionsStore();
  const open = vi.spyOn(sessions, "openListedSession").mockResolvedValue("shown");
  const drop = vi.spyOn(sessions, "dropPreview");
  const active = ref(true);
  const listKey = ref<string | null>("a");
  const firstId = ref<string | undefined>("s-1");
  const watchList = () => {
    unmount = mountComposable(() =>
      watchListPreview({ active: () => active.value, listKey: () => listKey.value, firstId: () => firstId.value }),
    ).unmount;
  };
  return { dom, sessions, open, drop, active, listKey, firstId, watchList };
}

afterEach(async () => {
  unmount?.();
  unmount = undefined;
  await harness.cleanup();
});

describe("watchListPreview", () => {
  it("reads the first row once per list and again when the list becomes another", async () => {
    const { open, listKey, firstId, watchList } = setup();
    watchList();
    expect(open.mock.calls).toEqual([["s-1", { preview: true }]]);
    firstId.value = "s-9";
    await nextTick();
    listKey.value = null;
    await nextTick();
    expect(open).toHaveBeenCalledTimes(1);
    listKey.value = "b";
    await nextTick();
    expect(open).toHaveBeenLastCalledWith("s-9", { preview: true });
  });

  it("drops the preview when the page shows something else, on a narrow screen, or with an empty list", async () => {
    const narrow = setup({ wide: false });
    narrow.watchList();
    expect(narrow.open).not.toHaveBeenCalled();
    expect(narrow.drop).toHaveBeenCalled();
    unmount!();

    const { open, drop, active, firstId, watchList } = setup();
    watchList();
    drop.mockClear();
    active.value = false;
    await nextTick();
    expect(drop).toHaveBeenCalledTimes(1);
    active.value = true;
    await nextTick();
    expect(open).toHaveBeenCalledTimes(2);
    firstId.value = undefined;
    await nextTick();
    expect(drop).toHaveBeenCalledTimes(2);
  });

  it("leaves a chosen Session, and one the address names, on show", async () => {
    const chosen = setup();
    await openSession("s-5");
    chosen.watchList();
    expect(chosen.open).not.toHaveBeenCalled();
    unmount!();
    const linked = setup({ search: "?session=s-2" });
    linked.watchList();
    expect(linked.open).not.toHaveBeenCalled();
  });

  it("keeps a refusal the address brought, and clears it once the list changes", async () => {
    const { sessions, open, listKey, watchList } = setup();
    sessions.refusal = "Gone.";
    watchList();
    expect(open).not.toHaveBeenCalled();
    listKey.value = "b";
    await nextTick();
    expect(sessions.refusal).toBe("");
    expect(open).toHaveBeenCalledTimes(1);
  });

  it.each(["previewDeclined", "turnedBack"] as const)("skips one list after %s, then reads the next", async (flag) => {
    const { sessions, open, listKey, watchList } = setup();
    sessions[flag] = true;
    watchList();
    expect(open).not.toHaveBeenCalled();
    expect(sessions[flag]).toBe(false);
    listKey.value = "b";
    await nextTick();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("returns focus to the row of the record that was read when it closes", async () => {
    const { dom, sessions, watchList } = setup();
    watchList();
    const button = new FakeElement();
    dom.document.querySelector.mockReturnValue(button);
    await openSession("s-3");
    await nextTick();
    sessions.dismissSessionDetail();
    await nextTick();
    await nextTick();
    expect(dom.document.querySelector).toHaveBeenCalledWith('[data-session-id="s-3"] button');
    expect(button.focus).toHaveBeenCalled();
  });
});

describe("openBesideList", () => {
  it("opens the row and moves the keyboard to the record only once it is shown", async () => {
    const { dom, open } = setup();
    const panel = new FakeElement();
    dom.document.querySelector.mockReturnValue(panel);
    open.mockResolvedValueOnce("failed");
    await openBesideList("s-1");
    expect(panel.focus).not.toHaveBeenCalled();
    await openBesideList("s-1");
    expect(panel.focus).toHaveBeenCalledTimes(1);
  });

  it("moves the keyboard at once to a record already previewed", async () => {
    const { dom } = setup();
    const panel = new FakeElement();
    dom.document.querySelector.mockReturnValue(panel);
    await openSession("s-1");
    const run = openBesideList("s-1");
    expect(panel.focus).toHaveBeenCalledTimes(1);
    await run;
  });
});
