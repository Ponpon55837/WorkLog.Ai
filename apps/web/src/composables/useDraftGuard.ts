import { watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, type RouteLocationNormalized } from "vue-router";
import { confirmAction } from "./useConfirm";
import { t } from "../i18n";

/** True when there is nothing unsaved, or its user chose to give it up. */
export async function mayDiscard(dirty: boolean): Promise<boolean> {
  if (!dirty) return true;
  return confirmAction({
    title: t("presentation.discard"),
    message: t("presentation.discardText"),
    confirmLabel: t("presentation.discardButton"),
    cancelLabel: t("presentation.keepEditing"),
    danger: true,
  });
}

/** Whether the draft differs from what it held when its editor opened. */
export function useDraftBaseline(open: () => boolean, draft: () => unknown): () => boolean {
  let opened = "";
  watch(
    open,
    (value) => {
      if (value) opened = JSON.stringify(draft());
    },
    { immediate: true },
  );
  return () => open() && JSON.stringify(draft()) !== opened;
}

/**
 * Asks before a navigation that would put another page or record in place of an unsaved draft. A change of address that
 * keeps the same page, project and tab (a filter written back, say) passes without asking.
 */
export function useDraftGuard(options: { dirty: () => boolean; discard: () => void }): void {
  function sameSubject(to: RouteLocationNormalized, from: RouteLocationNormalized): boolean {
    return (
      to.name === from.name &&
      to.params.tab === from.params.tab &&
      ["knowledgePage", "project"].every((key) => to.query[key] === from.query[key])
    );
  }

  async function mayLeave(): Promise<boolean> {
    const dirty = options.dirty();
    const confirmed = await mayDiscard(dirty);
    if (dirty && confirmed) options.discard();
    return confirmed;
  }

  onBeforeRouteLeave(mayLeave);
  onBeforeRouteUpdate((to, from) => sameSubject(to, from) || mayLeave());
}
