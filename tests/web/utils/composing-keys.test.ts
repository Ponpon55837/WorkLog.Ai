import { describe, expect, it, vi } from "vitest";
import { ignoreComposingKeys } from "../../../apps/web/src/utils/composing-keys.js";

describe("keys of an input method that is composing", () => {
  it("reach no later listener, neither as isComposing nor as Safari's 229", () => {
    const window = new EventTarget();
    const heard = vi.fn<() => void>();
    ignoreComposingKeys(window);
    window.addEventListener("keydown", heard);
    const key = (extra: { isComposing?: boolean; keyCode?: number }) =>
      window.dispatchEvent(Object.assign(new Event("keydown"), extra));

    key({ isComposing: true, keyCode: 13 });
    key({ isComposing: false, keyCode: 229 });
    expect(heard).not.toHaveBeenCalled();
    key({ isComposing: false, keyCode: 13 });
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
