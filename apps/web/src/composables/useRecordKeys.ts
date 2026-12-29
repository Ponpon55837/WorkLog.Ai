import { onBeforeUnmount, onMounted } from "vue";

const steps: Record<string, 1 | -1> = { j: 1, k: -1 };
/** Controls that already own their keys, and layers that close on Escape before the page does. */
const busySelector = "input, textarea, select, [contenteditable='true'], [role='tablist'], [role='radiogroup']";
const layerSelector = ".ui-side-panel, .ui-action-menu__panel";

/** J and K step through a list of records and Escape returns from the open one to its row. */
export function useRecordKeys(options: { step: (step: 1 | -1) => void; back: () => void }): void {
  // A layer closes on this same key before the page hears it, so whether one was open is read on the way down.
  let covered = false;

  function onKeydownCapture(): void {
    covered = document.body.classList.contains("modal-open") || Boolean(document.querySelector(layerSelector));
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || covered) return;
    if ((event.target as HTMLElement | null)?.closest(busySelector)) return;
    const step = steps[event.key];
    if (step) options.step(step);
    else if (event.key === "Escape") options.back();
    else return;
    event.preventDefault();
  }

  onMounted(() => {
    window.addEventListener("keydown", onKeydownCapture, true);
    window.addEventListener("keydown", onKeydown);
  });
  onBeforeUnmount(() => {
    window.removeEventListener("keydown", onKeydownCapture, true);
    window.removeEventListener("keydown", onKeydown);
  });
}
