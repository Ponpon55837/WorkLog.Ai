import { isRepeatedClick } from "../utils/repeated-click";

/** Mouse listeners for `v-on` on a backdrop: it closes only when the press and the release both land on it. */
export function useBackdropClose(close: () => void) {
  let pressed = false;
  let released = false;

  function onBackdrop(event: MouseEvent): boolean {
    return event.target === event.currentTarget;
  }

  return {
    mousedown(event: MouseEvent): void {
      pressed = onBackdrop(event);
      released = false;
    },
    mouseup(event: MouseEvent): void {
      released = onBackdrop(event);
    },
    // A drag across the dialog's edge is a click on the common ancestor, the backdrop, so its target alone proves nothing.
    click(event: MouseEvent): void {
      const both = pressed && released && onBackdrop(event) && !isRepeatedClick(event);
      pressed = false;
      released = false;
      if (both) close();
    },
  };
}
