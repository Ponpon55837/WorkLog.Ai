import { nextTick, onBeforeUnmount, watch, type Ref } from "vue";

const focusableSelector = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled):not([type='hidden'])",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

type Trap = { element: HTMLElement; onKeydown: (event: KeyboardEvent) => void; modal: boolean };

let scrollLocks = 0;
/** Open traps, the latest last: it covers the others, so only it answers keys. */
const traps: Trap[] = [];

function lockScroll(lock: boolean): void {
  scrollLocks = Math.max(0, scrollLocks + (lock ? 1 : -1));
  document.body.classList.toggle("modal-open", scrollLocks > 0);
}

/**
 * Listens on the document because a control that is disabled or removed while focused drops focus to the body, outside
 * every container. Those keys belong to the topmost modal; a non-modal panel only ever takes keys from inside it.
 */
function dispatchKeydown(event: KeyboardEvent): void {
  const top = traps.at(-1);
  const trap = top?.element.contains(event.target as Node)
    ? top
    : event.target === document.body
      ? [...traps].reverse().find((item) => item.modal)
      : undefined;
  trap?.onKeydown(event);
}

function removeTrap(trap: Trap | null): void {
  const index = trap ? traps.indexOf(trap) : -1;
  if (index < 0) return;
  traps.splice(index, 1);
  if (traps.length === 0) document.removeEventListener("keydown", dispatchKeydown);
}

export function useFocusTrap(
  container: Ref<HTMLElement | null>,
  active: Ref<boolean>,
  options: { onEscape: () => void; lockScroll?: boolean; trapTab?: boolean },
): void {
  let previousFocus: HTMLElement | null = null;
  let locked = false;
  let trap: Trap | null = null;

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
    if (event.key !== "Tab" || options.trapTab === false) {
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
    if (options.lockScroll === false || locked === value) {
      return;
    }
    locked = value;
    lockScroll(value);
  }

  async function activate(): Promise<void> {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setLocked(true);
    await nextTick();
    const element = container.value;
    // Closed again before it rendered: there is nothing to trap.
    if (!active.value || !element) return;
    removeTrap(trap);
    trap = { element, onKeydown: handleKeydown, modal: options.trapTab !== false };
    if (traps.push(trap) === 1) document.addEventListener("keydown", dispatchKeydown);
    const autofocus = element.querySelector<HTMLElement>("[autofocus]");
    (autofocus ?? focusables()[0] ?? element).focus();
  }

  function deactivate(): void {
    removeTrap(trap);
    trap = null;
    setLocked(false);
    if (previousFocus?.isConnected) {
      previousFocus.focus();
    }
    previousFocus = null;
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

  onBeforeUnmount(deactivate);
}
