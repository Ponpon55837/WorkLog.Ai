import { effectScope, nextTick, ref, shallowRef, watch } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFocusTrap } from "../../../apps/web/src/composables/useFocusTrap.js";

vi.mock("vue", async (original) => ({ ...(await original<typeof import("vue")>()), onBeforeUnmount: () => undefined }));

/** Just enough of the DOM for the trap: who contains a key's target, and one document listener. */
class FakeElement {
  readonly child = { matches: () => true };
  readonly button = { getClientRects: () => [{}], focus: vi.fn() };
  contains(node: unknown): boolean {
    return node === this || node === this.child;
  }
  matches(): boolean {
    return false;
  }
  querySelector(): null {
    return null;
  }
  querySelectorAll(): unknown[] {
    return [this.button];
  }
  focus(): void {}
}

const body = {};
let listener: ((event: unknown) => void) | undefined;

beforeEach(() => {
  listener = undefined;
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("document", {
    body: Object.assign(body, { classList: { toggle: () => undefined } }),
    activeElement: body,
    addEventListener: (_type: string, next: (event: unknown) => void) => (listener = next),
    removeEventListener: () => (listener = undefined),
  });
});

afterEach(() => vi.unstubAllGlobals());

async function open(modal: boolean) {
  const element = new FakeElement();
  const active = ref(true);
  const onEscape = vi.fn();
  effectScope().run(() =>
    useFocusTrap(shallowRef(element as unknown as HTMLElement), active, {
      onEscape,
      trapTab: modal,
      lockScroll: modal,
    }),
  );
  await nextTick();
  await nextTick();
  return {
    element,
    onEscape,
    async close() {
      active.value = false;
      await nextTick();
    },
  };
}

const press = (key: string, target: unknown) =>
  listener?.({ key, target, shiftKey: false, preventDefault: () => undefined, stopPropagation: () => undefined });
const escape = (target: unknown) => listener?.({ key: "Escape", target, stopPropagation: () => undefined });

describe("useFocusTrap keys", () => {
  it("leaves Esc elsewhere on the page alone while only a non-modal panel is open", async () => {
    const panel = await open(false);

    escape(body);
    escape({});
    expect(panel.onEscape).not.toHaveBeenCalled();
    escape(panel.element.child);
    expect(panel.onEscape).toHaveBeenCalledTimes(1);
    await panel.close();
  });

  it("gives keys from the body to the topmost modal only, and stops listening when none is left", async () => {
    const lower = await open(true);
    const upper = await open(true);

    escape(body);
    expect([lower.onEscape.mock.calls.length, upper.onEscape.mock.calls.length]).toEqual([0, 1]);
    await upper.close();
    escape(body);
    expect(lower.onEscape).toHaveBeenCalledTimes(1);
    await lower.close();
    expect(listener).toBeUndefined();
  });

  it("gives a modal the body keys a non-modal panel above it does not take", async () => {
    const dialog = await open(true);
    const panel = await open(false);

    escape(body);

    expect([dialog.onEscape.mock.calls.length, panel.onEscape.mock.calls.length]).toEqual([1, 0]);
    await panel.close();
    await dialog.close();
  });

  it("gives a key from a lower layer or from elsewhere on the page to the topmost modal", async () => {
    const lower = await open(true);
    const upper = await open(true);

    escape(lower.element.child);
    expect([lower.onEscape.mock.calls.length, upper.onEscape.mock.calls.length]).toEqual([0, 1]);
    escape({});
    expect([lower.onEscape.mock.calls.length, upper.onEscape.mock.calls.length]).toEqual([0, 2]);
    await upper.close();
    await lower.close();
  });

  it("keeps Shift+Tab inside while the dialog itself holds focus", async () => {
    const dialog = await open(true);
    Object.assign(document, { activeElement: dialog.element });
    dialog.element.button.focus.mockClear();

    listener?.({ key: "Tab", target: dialog.element, shiftKey: true, preventDefault: () => undefined });

    expect(dialog.element.button.focus).toHaveBeenCalledTimes(1);
    await dialog.close();
  });

  it("adds no layer for a trap a post-flush watcher closed again in the same update", async () => {
    const active = ref(false);
    const onEscape = vi.fn();
    effectScope().run(() => {
      useFocusTrap(shallowRef(new FakeElement() as unknown as HTMLElement), active, { onEscape });
      watch(active, () => (active.value = false), { flush: "post" });
    });

    active.value = true;
    await nextTick();
    await nextTick();

    expect(listener).toBeUndefined();
  });

  it("keeps one layer for a trap closed and reopened before its first activation finished", async () => {
    const active = ref(false);
    let flips = 0;
    effectScope().run(() => {
      useFocusTrap(shallowRef(new FakeElement() as unknown as HTMLElement), active, { onEscape: vi.fn() });
      watch(active, (value) => flips++ < 2 && (active.value = !value), { flush: "post" });
    });

    active.value = true;
    await nextTick();
    await nextTick();
    expect([flips > 1, active.value]).toEqual([true, true]);
    active.value = false;
    await nextTick();

    expect(listener).toBeUndefined();
  });

  it("moves Tab back in while a control disabled a moment ago still holds focus", async () => {
    const dialog = await open(true);
    Object.assign(document, { activeElement: dialog.element.child });
    dialog.element.button.focus.mockClear();

    press("Tab", dialog.element.child);

    expect(dialog.element.button.focus).toHaveBeenCalledTimes(1);
    await dialog.close();
  });
});
