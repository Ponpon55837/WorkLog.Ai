import { watch } from "vue";

/**
 * "Load more" hands the keyboard to the first row it brought, unless the reader has gone elsewhere while it loaded.
 * `ids` are in the order the list was read, so a new record at the top is not taken for the new rows.
 */
export function useFirstNewRow(ids: () => readonly string[], focusRow: (id: string) => void): { expect: () => void } {
  let before: readonly string[] | undefined;

  watch(
    ids,
    (now) => {
      if (!before) return;
      const seen = new Set(before);
      const last = now.reduce((found, id, index) => (seen.has(id) ? index : found), -1);
      const first = now[last + 1];
      if (last < 0 || !first) return;
      before = undefined;
      const active = document.activeElement;
      if (!active || active === document.body || active.closest(".ui-load-more")) focusRow(first);
    },
    { flush: "post" },
  );

  return {
    /** Call it as more rows are asked for. */
    expect: () => {
      before = [...ids()];
    },
  };
}
