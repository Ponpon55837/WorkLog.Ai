import { describe, expect, it, vi } from "vitest";
import { useBackdropClose } from "../../../apps/web/src/composables/useBackdropClose.js";

const backdrop = {};
const field = {};

function setup() {
  const close = vi.fn();
  const listeners = useBackdropClose(close);
  const send = (type: keyof typeof listeners, target: object, detail = 1) =>
    listeners[type]({ target, currentTarget: backdrop, detail } as unknown as MouseEvent);
  /** The browser clicks the nearest element that holds both ends of the press. */
  const drag = (from: object, to: object) => {
    send("mousedown", from);
    send("mouseup", to);
    send("click", from === to ? from : backdrop);
  };
  return { close, send, drag };
}

describe("useBackdropClose", () => {
  it.each([
    ["backdrop", "backdrop", backdrop, backdrop, 1],
    ["dialog", "backdrop", field, backdrop, 0],
    ["backdrop", "dialog", backdrop, field, 0],
    ["dialog", "dialog", field, field, 0],
  ])("pressed on the %s, released on the %s", (_from, _to, from, to, closes) => {
    const { close, drag } = setup();
    drag(from, to);
    expect(close).toHaveBeenCalledTimes(closes);
  });

  it("does not carry a press over to the next click", () => {
    const { close, send, drag } = setup();
    // The right button presses and releases without a click; a key then clicks a button inside the dialog.
    send("mousedown", backdrop);
    send("mouseup", backdrop);
    send("click", field);
    drag(field, backdrop);
    expect(close).not.toHaveBeenCalled();
    drag(backdrop, backdrop);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("ignores the second click of a double click, whose first one opened the dialog", () => {
    const { close, send } = setup();
    send("mousedown", backdrop, 2);
    send("mouseup", backdrop, 2);
    send("click", backdrop, 2);
    expect(close).not.toHaveBeenCalled();
  });
});
