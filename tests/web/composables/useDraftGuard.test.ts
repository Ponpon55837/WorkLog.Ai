import { getActivePinia } from "pinia";
import { h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter, RouterView, type Router } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useDraftBaseline,
  useDraftGuard,
  type DraftGuardOptions,
} from "../../../apps/web/src/composables/useDraftGuard.js";
import { useConfirmStore } from "../../../apps/web/src/stores/confirm.js";
import { useDraftsStore } from "../../../apps/web/src/stores/drafts.js";
import { hostRenderer } from "../helpers/host-renderer.js";
import { mountComposable } from "../helpers/mount-composable.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

type Listener = (event: { preventDefault: () => void }) => void;

let harness: ReturnType<typeof createStoreHarness>;
const unloadListeners = new Set<Listener>();

beforeEach(() => {
  harness = createStoreHarness(() => ({}));
  unloadListeners.clear();
  vi.stubGlobal("window", {
    addEventListener: (type: string, listener: Listener) => type === "beforeunload" && unloadListeners.add(listener),
    removeEventListener: (type: string, listener: Listener) =>
      type === "beforeunload" && unloadListeners.delete(listener),
  });
});

afterEach(async () => {
  await harness.cleanup();
  vi.unstubAllGlobals();
});

/** An editor over `text`; closing it empties the text, or does nothing during a save. */
function editor(more: Partial<DraftGuardOptions> = {}) {
  const text = ref("");
  const saving = ref(false);
  const closed = vi.fn(() => {
    if (!saving.value) text.value = "";
  });
  const options = { dirty: () => text.value !== "", discard: closed, busy: () => saving.value, ...more };
  return { text, saving, closed, options };
}

const asking = () => useConfirmStore().pending !== null;

describe("an editor's own ways to close", () => {
  it("closes at once without a draft, and asks with one", async () => {
    const { text, closed, options } = editor();
    const { result, unmount } = mountComposable(() => useDraftGuard(options));
    expect(await result.requestClose()).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);

    text.value = "typed";
    const kept = result.requestClose();
    expect(asking()).toBe(true);
    useConfirmStore().settle(false);
    expect(await kept).toBe(false);
    expect(text.value).toBe("typed");

    const dropped = result.requestClose();
    useConfirmStore().settle(true);
    expect(await dropped).toBe(true);
    expect(text.value).toBe("");
    unmount();
  });

  it("asks nothing during a save, and leaves it to the editor whether it closes once saved", async () => {
    const { text, saving, closed, options } = editor();
    const { result, unmount } = mountComposable(() => useDraftGuard(options));
    text.value = "typed";
    saving.value = true;
    expect(await result.requestClose()).toBe(false);
    expect(asking()).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(text.value).toBe("typed");
    unmount();
  });
});

describe("a reload", () => {
  it("is listened for only while there is a draft, and never after the editor is gone", async () => {
    const { text, options } = editor();
    const { unmount } = mountComposable(() => useDraftGuard(options));
    expect(unloadListeners.size).toBe(0);
    text.value = "typed";
    await nextTick();
    expect(unloadListeners.size).toBe(1);
    const event = { preventDefault: vi.fn() };
    for (const listener of unloadListeners) listener(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();

    text.value = "";
    await nextTick();
    expect(unloadListeners.size).toBe(0);
    text.value = "typed again";
    await nextTick();
    unmount();
    expect(unloadListeners.size).toBe(0);
  });

  it("is still watched for one editor after another is gone", async () => {
    const first = editor();
    const second = editor();
    const one = mountComposable(() => useDraftGuard(first.options));
    const two = mountComposable(() => useDraftGuard(second.options));
    first.text.value = second.text.value = "typed";
    await nextTick();
    expect(unloadListeners.size).toBe(2);
    one.unmount();
    expect(unloadListeners.size).toBe(1);
    two.unmount();
  });
});

describe("useDraftBaseline", () => {
  it("compares with what the editor was filled with as it opened, and only while it is open", async () => {
    const open = ref(false);
    const form = ref({ title: "" });
    const { result: changed, unmount } = mountComposable(() =>
      useDraftBaseline(
        () => open.value,
        () => form.value,
      ),
    );
    form.value.title = "left from before";
    expect(changed()).toBe(false);
    open.value = true;
    form.value = { title: "Gate" };
    await nextTick();
    expect(changed()).toBe(false);
    form.value.title = "Gates";
    expect(changed()).toBe(true);
    form.value.title = "Gate";
    expect(changed()).toBe(false);
    form.value.title = "Gates";
    open.value = false;
    expect(changed()).toBe(false);
    unmount();
  });
});

describe("another page", () => {
  async function onPage(options: DraftGuardOptions): Promise<{ router: Router; unmount: () => void }> {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          name: "reports",
          path: "/reports/:tab?",
          component: {
            setup() {
              useDraftGuard(options);
              return () => h("reports");
            },
          },
        },
        { name: "sessions", path: "/sessions", component: { render: () => h("sessions") } },
      ],
    });
    await router.push("/reports/overview?date=2026-09-10&q=a");
    const app = hostRenderer.createApp({ render: () => h(RouterView) });
    app.use(getActivePinia()!).use(router);
    app.mount({ type: "root", props: {}, children: [] });
    await router.isReady();
    return { router, unmount: () => app.unmount() };
  }

  it("asks when the page's subject changes, and not for another part of the address", async () => {
    const { text, options } = editor({ subject: ["date"] });
    const { router, unmount } = await onPage(options);
    await router.push("/reports/overview?date=2026-09-11");
    text.value = "typed";
    await router.push("/reports/overview?date=2026-09-11&q=b");
    expect(asking()).toBe(false);
    expect(router.currentRoute.value.query["q"]).toBe("b");

    for (const path of ["/reports/overview?date=2026-09-12&q=b", "/reports/trend?date=2026-09-11&q=b", "/sessions"]) {
      const leaving = router.push(path);
      await eventually(() => expect(asking(), path).toBe(true));
      useConfirmStore().settle(false);
      await leaving;
      expect(router.currentRoute.value.fullPath, path).toBe("/reports/overview?date=2026-09-11&q=b");
      expect(text.value).toBe("typed");
    }
    const leaving = router.push("/sessions");
    await eventually(() => expect(asking()).toBe(true));
    useConfirmStore().settle(true);
    await leaving;
    expect(router.currentRoute.value.name).toBe("sessions");
    expect(text.value).toBe("");
    unmount();
  });

  it("asks nothing for an editor that stays open over every page", async () => {
    const { text, options } = editor();
    const { router, unmount } = await onPage(options);
    text.value = "typed";
    await router.push("/sessions");
    expect(asking()).toBe(false);
    expect(router.currentRoute.value.name).toBe("sessions");
    unmount();
  });
});

it("tells the drafts store of every open draft, and takes itself out when it goes", async () => {
  const first = editor();
  const second = editor();
  const drafts = useDraftsStore();
  const one = mountComposable(() => useDraftGuard(first.options));
  const two = mountComposable(() => useDraftGuard(second.options));
  expect(drafts.unsaved).toBe(false);
  first.text.value = second.text.value = "typed";
  expect(drafts.unsaved).toBe(true);
  drafts.discardAll();
  expect([first.text.value, second.text.value]).toEqual(["", ""]);
  expect(drafts.unsaved).toBe(false);

  first.text.value = "typed";
  expect(drafts.unsaved).toBe(true);
  one.unmount();
  expect(drafts.unsaved).toBe(false);
  two.unmount();
});
