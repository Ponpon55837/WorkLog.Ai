import { afterEach, describe, expect, it } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import {
  keyHints,
  useReaderFullKeys,
  watchFullTarget,
  watchKeyHints,
} from "../../../apps/web/src/composables/useShellKeys.js";
import { useReaderFull } from "../../../apps/web/src/composables/useReaderDock.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { mountComposable } from "../helpers/mount-composable.js";
import { FakeElement, stubWindow } from "../helpers/fake-window.js";

let harness: ReturnType<typeof createStoreHarness> | undefined;
const scopes: ReturnType<typeof effectScope>[] = [];
const mounted: Array<() => void> = [];

function scoped(run: () => void): void {
  const scope = effectScope();
  scope.run(run);
  scopes.push(scope);
}

function shellKeys(options: { wide?: boolean } = {}) {
  harness = createStoreHarness();
  const dom = stubWindow(options);
  const component = mountComposable(() => useReaderFullKeys());
  mounted.push(component.unmount);
  return { dom, component, full: useReaderFull(), ...component.result };
}

afterEach(async () => {
  for (const unmount of mounted.splice(0)) unmount();
  for (const scope of scopes.splice(0)) scope.stop();
  useReaderFull().value = false;
  await harness?.cleanup();
  harness = undefined;
});

describe("keyHints", () => {
  it("offers search alone until something registers keys, and forgets them when its owner is gone", () => {
    expect(keyHints.value).toEqual(["search"]);
    const scope = effectScope();
    scope.run(() => watchKeyHints(() => ["back", "step"]));
    expect(keyHints.value).toEqual(["step", "back", "search"]);
    scope.stop();
    expect(keyHints.value).toEqual(["search"]);
  });

  it("offers the full page only while a reading column can take it", () => {
    const active = ref(false);
    scoped(() => watchFullTarget(() => active.value));
    expect(keyHints.value).toEqual(["search"]);
    active.value = true;
    expect(keyHints.value).toEqual(["search", "full"]);
  });
});

describe("useReaderFullKeys", () => {
  it("opens the full page with F, leaves it with Escape, and keeps the Escape from the record", () => {
    const { dom, full } = shellKeys();
    scoped(() => watchFullTarget(() => true));
    expect(dom.press("f").preventDefault).toHaveBeenCalled();
    expect(full.value).toBe(true);
    const escape = dom.press("Escape");
    expect(full.value).toBe(false);
    expect(escape.stopPropagation).toHaveBeenCalled();
  });

  it("leaves Escape alone while the page is not full", () => {
    const { dom } = shellKeys();
    expect(dom.press("Escape").preventDefault).not.toHaveBeenCalled();
  });

  it("does nothing without a column to give the page to, or on a narrow screen", () => {
    const none = shellKeys();
    none.dom.press("f");
    none.toggle();
    expect(none.full.value).toBe(false);
    const narrow = shellKeys({ wide: false });
    scoped(() => watchFullTarget(() => true));
    narrow.dom.press("f");
    expect(narrow.full.value).toBe(false);
  });

  it("types an f into a field, and leaves the keys of a dialog or a modified key to their owner", () => {
    const { dom, full } = shellKeys();
    scoped(() => watchFullTarget(() => true));
    dom.press("f", { target: new FakeElement(["textarea"]) });
    dom.press("f", { target: new FakeElement(["role='menu'"]) });
    dom.press("f", { ctrlKey: true });
    dom.press("x");
    expect(full.value).toBe(false);
  });

  it("leaves the full page when no column can take it any more", async () => {
    const { full, toggle } = shellKeys();
    const active = ref(true);
    scoped(() => watchFullTarget(() => active.value));
    await nextTick();
    toggle();
    expect(full.value).toBe(true);
    active.value = false;
    await nextTick();
    expect(full.value).toBe(false);
  });

  it("moves focus from the hidden list into the reader and returns it to where it was", async () => {
    const { dom, toggle } = shellKeys();
    scoped(() => watchFullTarget(() => true));
    const opener = new FakeElement([".workbench__list"]);
    const reader = new FakeElement();
    dom.document.activeElement = opener;
    dom.document.querySelector.mockReturnValue(reader);
    toggle();
    await nextTick();
    expect(reader.focus).toHaveBeenCalled();
    dom.document.activeElement = reader;
    toggle();
    await nextTick();
    expect(opener.focus).toHaveBeenCalled();
  });

  it("stops listening once the shell is gone", () => {
    const { dom, component } = shellKeys();
    expect(dom.listenerCount()).toBe(1);
    component.unmount();
    mounted.splice(0);
    expect(dom.listenerCount()).toBe(0);
  });
});
