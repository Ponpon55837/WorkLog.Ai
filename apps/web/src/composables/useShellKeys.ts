import { computed, onBeforeUnmount, onMounted, onScopeDispose, shallowReactive, watch } from "vue";
import { useMediaQuery } from "./useMediaQuery";
import { useReaderFull } from "./useReaderDock";

/** What the keys do on the page on screen; searching works everywhere, so it is not registered. */
export type KeyHint = "step" | "read" | "back" | "full";

const hintOrder: readonly (KeyHint | "search")[] = ["step", "read", "back", "search", "full"];
const hintSources = shallowReactive(new Set<() => readonly KeyHint[]>());
const fullTargets = shallowReactive(new Set<() => boolean>());

const canReadFull = computed(() => [...fullTargets].some((target) => target()));

export const keyHints = computed(() => {
  const present = new Set<KeyHint | "search">([...hintSources].flatMap((source) => source()));
  present.add("search");
  if (canReadFull.value) present.add("full");
  return hintOrder.filter((hint) => present.has(hint));
});

/** Registers the keys a component answers to, for as long as it lives. */
export function watchKeyHints(source: () => readonly KeyHint[]): void {
  hintSources.add(source);
  onScopeDispose(() => hintSources.delete(source));
}

/** Registers a reading column that F can give the whole page to. */
export function watchFullTarget(active: () => boolean): void {
  fullTargets.add(active);
  onScopeDispose(() => fullTargets.delete(active));
}

/** F and Esc for reading on the full page; used once, by the app shell. */
export function useReaderFullKeys(): { canFull: typeof canReadFull; toggle: () => void } {
  const full = useReaderFull();
  const wide = useMediaQuery("(min-width: 768px)");
  const canFull = computed(() => wide.value && canReadFull.value);
  let opener: HTMLElement | null = null;

  function toggle(): void {
    if (full.value) {
      full.value = false;
      return;
    }
    if (!canFull.value) return;
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    full.value = true;
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    // A dialog or menu above the reader keeps its own keys.
    if (target?.closest("[aria-modal='true']:not(.ui-side-panel), [role='menu'], [role='listbox']")) return;
    if (event.key === "Escape") {
      if (!full.value) return;
      // Esc leaves the full page first; the record stays open.
      event.preventDefault();
      event.stopPropagation();
      full.value = false;
      return;
    }
    // A letter typed into a field is text; a checkbox takes none.
    const typing = target?.closest("input:not([type='checkbox']), textarea, select, [contenteditable='true']");
    if (event.key !== "f" || typing) return;
    if (!full.value && !canFull.value) return;
    event.preventDefault();
    toggle();
  }

  watch(canFull, (possible) => {
    if (!possible) full.value = false;
  });
  // The list is hidden on the full page, so focus moves into the reader and comes back afterwards.
  watch(
    full,
    (on) => {
      const active = document.activeElement;
      const reader = document.querySelector<HTMLElement>("main .ui-side-panel, main .workbench__main");
      if (on) {
        if (active?.closest(".workbench__list")) reader?.focus({ preventScroll: true });
        return;
      }
      if (opener?.isConnected && (active === document.body || active === reader)) {
        opener.focus({ preventScroll: true });
      }
      opener = null;
    },
    { flush: "post" },
  );

  onMounted(() => window.addEventListener("keydown", onKeydown, true));
  onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown, true));

  return { canFull, toggle };
}
