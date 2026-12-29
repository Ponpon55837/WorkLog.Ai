/** A key the input method is still composing with. Safari reports the Enter that ends a composition only as 229. */
function isComposingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/**
 * Keeps composing keys from every shortcut, dialog, popover and palette: they pick or cancel text and are no command.
 * Call once, before anything else listens: listeners on the window's capture phase run in the order they were added.
 */
export function ignoreComposingKeys(target: EventTarget = window): void {
  target.addEventListener(
    "keydown",
    (event) => {
      if (isComposingKey(event as KeyboardEvent)) event.stopImmediatePropagation();
    },
    true,
  );
}
