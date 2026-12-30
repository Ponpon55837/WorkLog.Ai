import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHotkeys } from "../../../apps/web/src/composables/useHotkeys.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { mountComposable } from "../helpers/mount-composable.js";
import { FakeElement, stubWindow } from "../helpers/fake-window.js";

const push = vi.hoisted(() => vi.fn());
vi.mock("../../../apps/web/src/router", () => ({ router: { push } }));

let harness: ReturnType<typeof createStoreHarness>;
let dom: ReturnType<typeof stubWindow>;
let unmount: () => void;
let openPalette: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  vi.useFakeTimers();
  push.mockReset();
  harness = createStoreHarness();
  dom = stubWindow();
  openPalette = vi.fn<() => void>();
  unmount = mountComposable(() => useHotkeys({ openPalette })).unmount;
});

afterEach(async () => {
  unmount();
  await harness.cleanup();
  vi.useRealTimers();
});

describe("useHotkeys", () => {
  it.each([
    ["Ctrl+K", "K", { ctrlKey: true }],
    ["Cmd+K", "k", { metaKey: true }],
    ["the slash", "/", {}],
  ])("opens the palette with %s", (_name, key, init) => {
    expect(dom.press(key, init).preventDefault).toHaveBeenCalled();
    expect(openPalette).toHaveBeenCalledTimes(1);
  });

  it("goes to the page a G sequence names, the open items through their tab", () => {
    dom.press("g");
    dom.press("R");
    expect(push).toHaveBeenLastCalledWith({ name: "reports" });
    dom.press("g");
    dom.press("o");
    expect(push).toHaveBeenLastCalledWith({ name: "sessions", params: { tab: "outstanding" } });
  });

  it("forgets the G after a second, and a letter that names no page goes nowhere", () => {
    dom.press("g");
    vi.advanceTimersByTime(1_000);
    dom.press("r");
    dom.press("g");
    dom.press("z");
    dom.press("r");
    expect(push).not.toHaveBeenCalled();
  });

  it("leaves the keys of a field, of a modal and of a modified key alone", () => {
    dom.press("/", { target: new FakeElement(["textarea"]) });
    dom.press("/", { altKey: true });
    dom.press("/", { ctrlKey: true });
    dom.document.body.classList.contains.mockReturnValue(true);
    dom.press("/");
    expect(openPalette).not.toHaveBeenCalled();
  });

  it("stops listening once unmounted", () => {
    unmount();
    expect(dom.listenerCount()).toBe(0);
  });
});
