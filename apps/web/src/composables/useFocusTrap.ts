import { nextTick, onBeforeUnmount, toValue, watch, type MaybeRefOrGetter, type Ref } from "vue";

const focusableSelector = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled):not([type='hidden'])",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "[tabindex]:not([tabindex='-1'])",
]
  .map((control) => `${control}:not([inert] *)`)
  .join(",");

/** `outside`: also takes keys whose target is not in the layer on top. A layer without an element contains no target. */
export type KeyLayer = { element?: HTMLElement; onKeydown: (event: KeyboardEvent) => void; outside: boolean };

let scrollLocks = 0;
/** Open layers, the latest last: it covers the others. */
const layers: KeyLayer[] = [];

function lockScroll(lock: boolean): void {
  scrollLocks = Math.max(0, scrollLocks + (lock ? 1 : -1));
  document.body.classList.toggle("modal-open", scrollLocks > 0);
}

/**
 * Listens on the document because focus can leave every layer, and hands each key to one layer: the top one if it
 * holds the target, else the latest `outside` one, so one Esc closes at most one layer.
 */
function dispatchKeydown(event: KeyboardEvent): void {
  const top = layers.at(-1);
  const layer = top?.element?.contains(event.target as Node) ? top : [...layers].reverse().find((item) => item.outside);
  layer?.onKeydown(event);
}

export function pushKeyLayer(layer: KeyLayer): void {
  if (layers.push(layer) === 1) document.addEventListener("keydown", dispatchKeydown);
}

export function removeKeyLayer(layer: KeyLayer | null): void {
  const index = layer ? layers.indexOf(layer) : -1;
  if (index < 0) return;
  layers.splice(index, 1);
  if (layers.length === 0) document.removeEventListener("keydown", dispatchKeydown);
}

export function useFocusTrap(
  container: Ref<HTMLElement | null>,
  active: Ref<boolean>,
  options: {
    onEscape: () => void;
    lockScroll?: MaybeRefOrGetter<boolean>;
    trapTab?: MaybeRefOrGetter<boolean>;
    /** False when the layer opens without being asked for: focus stays where it is, and closing gives none back. */
    takeFocus?: MaybeRefOrGetter<boolean>;
  },
): void {
  let previousFocus: HTMLElement | null = null;
  let locked = false;
  let trap: KeyLayer | null = null;

  function trapsTab(): boolean {
    return toValue(options.trapTab) !== false;
  }

  function focusables(): HTMLElement[] {
    return Array.from(container.value?.querySelectorAll<HTMLElement>(focusableSelector) ?? []).filter(
      (element) => element.getClientRects().length > 0,
    );
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.stopPropagation();
      options.onEscape();
      return;
    }
    if (event.key !== "Tab" || !trapsTab()) {
      return;
    }
    const items = focusables();
    const first = items[0];
    const last = items.at(-1);
    if (!first || !last) {
      event.preventDefault();
      return;
    }
    const current = document.activeElement;
    // A control disabled a moment ago can still hold focus, and Tab would walk from it past the container's end.
    const outside = !current || !container.value?.contains(current) || current.matches(":disabled");
    if (event.shiftKey && (outside || current === first || current === container.value)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (outside || current === last)) {
      event.preventDefault();
      first.focus();
    }
  }

  function setLocked(value: boolean): void {
    const next = value && toValue(options.lockScroll) !== false;
    if (locked === next) return;
    locked = next;
    lockScroll(next);
  }

  /** The container moved between covering the page and standing beside it; moving an element drops its focus. */
  function adapt(): void {
    if (!trap || !container.value) return;
    trap.outside = trapsTab();
    setLocked(true);
    const current = document.activeElement;
    // Covering the page now, it may not leave focus on something underneath.
    if (current === document.body || (trapsTab() && !container.value.contains(current))) container.value.focus();
  }

  async function activate(): Promise<void> {
    const takesFocus = toValue(options.takeFocus) !== false;
    previousFocus = takesFocus && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setLocked(true);
    await nextTick();
    const element = container.value;
    // Closed again before it rendered: there is nothing to trap.
    if (!active.value || !element) return;
    removeKeyLayer(trap);
    trap = { element, onKeydown: handleKeydown, outside: trapsTab() };
    pushKeyLayer(trap);
    if (!takesFocus) return;
    // Not the native attribute: a browser may act on that one frames later and take focus back (WebKit does).
    const autofocus = element.querySelector<HTMLElement>("[data-autofocus]");
    (autofocus ?? focusables()[0] ?? element).focus();
  }

  function deactivate(): void {
    removeKeyLayer(trap);
    trap = null;
    setLocked(false);
    const opener = previousFocus;
    previousFocus = null;
    if (!opener?.isConnected) return;
    opener.focus();
    // A docked panel hides what it replaced until it is out of the page, and a hidden element takes no focus.
    if (document.activeElement !== opener) void nextTick(() => opener.focus());
  }

  watch(
    active,
    (value) => {
      if (value) {
        void activate();
      } else {
        deactivate();
      }
    },
    { immediate: true },
  );

  watch(trapsTab, adapt, { flush: "post" });

  onBeforeUnmount(deactivate);
}
