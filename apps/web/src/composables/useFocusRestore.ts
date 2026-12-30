import { nextTick, onScopeDispose, ref, type ComponentPublicInstance } from "vue";

type FocusRestoreOptions = { rowIdAttribute: string; actionSelector: string };

/**
 * An action removes its row once the list refetches, so focus would fall to the page; keep it in the list instead.
 * The intent stays armed until the user takes over (pointer or key), the next restore replaces it, or the scope ends;
 * a restore called after the scope ends arms nothing.
 * It is never spent by a call order: every list refresh while armed re-checks where focus is.
 */
export function useFocusRestore(options: FocusRestoreOptions) {
  const boxRef = ref<ComponentPublicInstance | null>(null);
  const listRef = ref<(ComponentPublicInstance & { focusItem: (index: number) => Promise<void> }) | null>(null);
  let pending: { nextItemId?: string } | undefined;
  // The container focused only because nothing better existed yet; a later refresh may offer a real control.
  let stopgap: HTMLElement | undefined;
  // A restore that resolves after the scope ends must not arm listeners nobody will remove.
  let disposed = false;
  const rowSelector = `[${options.rowIdAttribute}]`;
  const datasetKey = options.rowIdAttribute
    .replace(/^data-/, "")
    .replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

  /** Focus on the page, or on a toast that is leaving, counts as lost. */
  function focusIsLost(): boolean {
    const active = document.activeElement;
    return !active || active === document.body || active === stopgap || Boolean(active.closest(".ui-toast-host"));
  }

  function disarm(): void {
    pending = undefined;
    stopgap = undefined;
    document.removeEventListener("pointerdown", disarm, true);
    document.removeEventListener("keydown", disarm, true);
  }

  function focusIfLost(): void {
    if (!pending || !focusIsLost()) return;
    const { nextItemId } = pending;
    stopgap = undefined;
    const root = listRef.value?.$el as HTMLElement | undefined;
    if (!root) {
      const box = boxRef.value?.$el as HTMLElement | undefined;
      const control = box?.querySelector<HTMLElement>(".ui-empty button, .ui-flash button");
      if (control) return control.focus();
      if (!box) return;
      if (!box.hasAttribute("tabindex")) box.tabIndex = -1;
      stopgap = box;
      box.focus();
      return;
    }
    const rows = [...root.querySelectorAll<HTMLElement>(rowSelector)];
    const row = rows.find((element) => element.dataset[datasetKey] === nextItemId) ?? rows[0];
    const action = row?.querySelector<HTMLElement>(`${options.actionSelector}:not(:disabled)`);
    if (action) return action.focus();
    if (!root.hasAttribute("tabindex")) root.tabIndex = -1;
    stopgap = root;
    root.focus();
  }

  async function restoreFocus(nextItemId?: string): Promise<void> {
    disarm();
    if (disposed) return;
    pending = { nextItemId };
    document.addEventListener("pointerdown", disarm, true);
    document.addEventListener("keydown", disarm, true);
    await nextTick();
    focusIfLost();
  }

  function settleFocus(): void {
    focusIfLost();
  }

  onScopeDispose(() => {
    disposed = true;
    disarm();
  });

  return { boxRef, listRef, restoreFocus, settleFocus };
}
