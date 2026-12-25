import { nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";
import { useSessionsStore } from "../stores/sessions";
import { useMediaQuery } from "./useMediaQuery";
import { watchKeyHints } from "./useShellKeys";

/** The reader width where the Workbench puts the side column beside the record. */
const SIDE_COLUMN_WIDTH = 900;

/**
 * A list-and-reader page on the Workbench: J and K move through the list, Enter reads, Esc goes back to the list, the
 * side column follows the reader's width, and the control that opened a whole Session gets the focus back. F and the
 * full page belong to the shell.
 */
export function useReaderBoard(options: {
  /** An element inside the reader; it comes and goes with the columns. */
  content: Readonly<Ref<HTMLElement | null>>;
  /** An element inside the list, to return the focus to its chosen row. */
  list: Readonly<Ref<HTMLElement | null>>;
  step: (by: number) => void;
  /** Whether the list holds anything to read. */
  readable: () => boolean;
}) {
  const sessionsStore = useSessionsStore();
  const wide = useMediaQuery("(min-width: 768px)");
  /** A narrow screen shows the list until a row is opened. */
  const reading = ref(false);
  /** The reader is wide enough for the right column. */
  const beside = ref(false);
  let observer: ResizeObserver | undefined;
  /** The control that opened a whole Session. */
  let opener: HTMLElement | null = null;

  async function back(): Promise<void> {
    reading.value = false;
    await nextTick();
    options.list.value?.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
  }

  /** A row was chosen, or J and K moved: the reader starts from its top. */
  function toTop(): void {
    options.content.value?.closest(".workbench__main")?.scrollTo(0, 0);
    options.content.value?.closest(".workbench__reader")?.scrollTo(0, 0);
  }

  /** A row opened by keyboard moves the focus on to what it opened; a click leaves it on the row. */
  async function enter(event: MouseEvent): Promise<void> {
    if (event.detail !== 0) return;
    await nextTick();
    options.content.value?.closest<HTMLElement>(".workbench__main")?.focus({ preventScroll: true });
  }

  function openSession(sessionId: string, failureMessage: string, returnTo?: HTMLElement | null): void {
    opener = returnTo ?? (document.activeElement as HTMLElement | null);
    void sessionsStore.openSessionDetail(sessionId, { failureMessage });
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable], [role='menu'], [role='listbox']")) return;
    if (document.body.classList.contains("modal-open") || document.querySelector(".ui-side-panel")) return;
    if (event.key === "j") options.step(1);
    else if (event.key === "k") options.step(-1);
    else if (event.key === "Escape" && (wide.value ? target?.closest(".workbench__reader") : reading.value))
      void back();
    else return;
    event.preventDefault();
  }

  watch(
    options.content,
    (element) => {
      observer?.disconnect();
      const reader = element?.closest<HTMLElement>(".workbench__reader");
      if (!reader || typeof ResizeObserver === "undefined") return;
      // Hidden under a docked Session the reader measures nothing: the column stays, with the control that opened it.
      observer = new ResizeObserver(() => {
        if (reader.clientWidth > 0) beside.value = reader.clientWidth >= SIDE_COLUMN_WIDTH;
      });
      observer.observe(reader);
    },
    { flush: "post" },
  );

  // The docked Session stands where the reader is, so the panel cannot focus its hidden opener while it closes.
  watch(
    () => sessionsStore.selectedDetail,
    (open) => {
      if (open || !opener) return;
      const target = opener;
      opener = null;
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) target.focus();
      });
    },
  );

  watchKeyHints(() => (options.readable() ? ["step", "read", "back"] : []));
  onMounted(() => window.addEventListener("keydown", onKeydown));
  onBeforeUnmount(() => {
    window.removeEventListener("keydown", onKeydown);
    observer?.disconnect();
  });

  return { wide, reading, beside, back, toTop, enter, openSession };
}
