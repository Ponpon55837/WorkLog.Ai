import { computed, nextTick, ref, watch, type Ref, type WatchSource } from "vue";
import { revealRow } from "../utils/reveal-row";
import { useMediaQuery } from "./useMediaQuery";
import { useRecordKeys } from "./useRecordKeys";
import { watchKeyHints } from "./useShellKeys";

/**
 * The record a list-and-reader page shows: the chosen one, or on a wide screen the first of the list. The first one is
 * held by id, so a refetch that puts a new record above it leaves the reader where it is. A record that was named and
 * cannot be opened is never stood in for: nothing is shown until a record is picked or the list's scope changes.
 */
export function useSelectedRecord(options: {
  chosenId: Ref<string>;
  /** Ids in the order the list shows them. */
  ids: () => string[];
  /** Changing what is listed starts over from the first record, unless the chosen one is listed still. */
  scope: WatchSource[];
  /** Whether `ids` answers the scope as it is now, for a list whose rows stay until the next ones are read. */
  settled?: () => boolean;
  /** The attribute that carries the id on the element holding a row's button. */
  rowAttribute: string;
  /** Falls back to the first record when the held one is no longer listed, for a list that holds every record. */
  dropMissing?: boolean;
  /** A list that grows: "next" on its last row reads the rows after it. */
  more?: { has: () => boolean; load: () => Promise<void> };
}) {
  const wide = useMediaQuery("(min-width: 768px)");
  const heldId = ref("");
  const list = ref<HTMLElement | null>(null);
  /** Why the named record is not shown. */
  const refusal = ref("");
  /** The scope changed, and its rows have not been looked through for the record on show. */
  const rescoped = ref(false);

  const shownId = computed(() => options.chosenId.value || (wide.value && !refusal.value ? heldId.value : ""));
  const index = computed(() => options.ids().indexOf(shownId.value));
  const hasPrevious = computed(() => index.value > 0);
  const hasNext = computed(
    () => index.value >= 0 && (index.value < options.ids().length - 1 || Boolean(options.more?.has())),
  );

  function rowButton(id: string): HTMLElement | null | undefined {
    return list.value?.querySelector<HTMLElement>(`[${options.rowAttribute}="${CSS.escape(id)}"] button`);
  }

  function refuse(reason: string): void {
    refusal.value = reason;
    options.chosenId.value = "";
  }

  function choose(id: string): void {
    refusal.value = "";
    heldId.value = id;
    options.chosenId.value = id;
  }

  /** Hands the keyboard to a row of the list. */
  function focusRow(id: string): void {
    rowButton(id)?.focus({ preventScroll: true });
    revealRow(rowButton(id));
  }

  /** The row after the last one; a grouped list can put every new row above it, and then the first of those is next. */
  async function readBeyond(): Promise<string | undefined> {
    const from = shownId.value;
    const before = new Set(options.ids());
    await options.more?.load();
    await nextTick();
    if (shownId.value !== from) return undefined;
    return options.ids()[index.value + 1] ?? options.ids().find((id) => !before.has(id));
  }

  async function step(direction: 1 | -1): Promise<void> {
    const beyond = direction === 1 && index.value === options.ids().length - 1 && options.more?.has();
    const id = beyond ? await readBeyond() : options.ids()[index.value < 0 ? 0 : index.value + direction];
    if (!id) return;
    choose(id);
    await nextTick();
    revealRow(rowButton(id));
  }

  /** Back to the list, with focus on the row that was open. */
  async function back(): Promise<void> {
    const id = shownId.value;
    if (!wide.value) {
      heldId.value = "";
      options.chosenId.value = "";
    }
    await nextTick();
    rowButton(id)?.focus();
    revealRow(rowButton(id));
  }

  // In the same tick as the change, so a refusal that follows a change of scope outlasts it.
  watch(
    options.scope,
    () => {
      refusal.value = "";
      rescoped.value = true;
      // Before the new list has answered, so a scroll made while waiting is kept.
      list.value?.closest(".workbench__body")?.scrollTo?.({ top: 0 });
    },
    { flush: "sync" },
  );
  // A new name, from the address or the command palette, is tried afresh.
  watch(options.chosenId, (id) => {
    if (id) refusal.value = "";
    // An address that changes the scope too names its record for the new one; `choose` holds what it chooses.
    if (id && id !== heldId.value) rescoped.value = false;
  });
  watch(
    () => rescoped.value && (options.settled?.() ?? true),
    (ready) => {
      if (!ready) return;
      rescoped.value = false;
      if (options.ids().includes(options.chosenId.value)) return;
      options.chosenId.value = "";
      heldId.value = options.ids()[0] ?? "";
    },
    { flush: "post" },
  );
  watch(
    () => {
      const ids = options.ids();
      const gone = options.dropMissing && !ids.includes(heldId.value);
      return [gone ? "" : heldId.value, ids[0] ?? ""] as const;
    },
    ([held, first]) => {
      if (!held && first) heldId.value = first;
    },
    { immediate: true },
  );

  useRecordKeys({ step: (direction) => void step(direction), back: () => void back() });
  watchKeyHints(() => (options.ids().length > 0 ? ["step", "read", "back"] : []));

  return { list, shownId, index, hasPrevious, hasNext, wide, refusal, choose, refuse, focusRow, step, back };
}
