import { nextTick, ref } from "vue";

/**
 * A control disabled while its task runs drops focus to the page. The focus trap keeps Esc and Tab working; this puts
 * focus back on the control the user was on.
 */
export async function keepingFocus(task: () => Promise<void>): Promise<void> {
  const origin = typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);
  await task();
  await nextTick();
  if (origin?.isConnected && document.activeElement === document.body && !origin.matches(":disabled")) origin.focus();
}

/**
 * Saving and closing a dialog. Asked to close while a save runs, it closes once saved, and stays with the reason when
 * the save fails. `staysOpen` is for a dialog of several settings, which an ordinary save leaves open.
 */
export function useDialogSave(closeDialog: () => void, { staysOpen = false } = {}) {
  const saving = ref(false);
  const closeWanted = ref(false);
  const error = ref("");

  function close(): void {
    if (saving.value) closeWanted.value = true;
    else closeDialog();
  }

  /** The task answers `null` when saved, otherwise why not. */
  async function save(task: () => Promise<string | null>): Promise<void> {
    if (saving.value) return;
    await keepingFocus(async () => {
      saving.value = true;
      error.value = "";
      try {
        error.value = (await task()) ?? "";
      } finally {
        saving.value = false;
      }
    });
    const closes = !error.value && (closeWanted.value || !staysOpen);
    closeWanted.value = false;
    if (closes) closeDialog();
  }

  return { saving, closeWanted, error, close, save };
}
