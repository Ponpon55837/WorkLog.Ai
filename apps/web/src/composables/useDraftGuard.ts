import { onBeforeRouteLeave, onBeforeRouteUpdate, type RouteLocationNormalized } from "vue-router";
import { confirmAction } from "./useConfirm";
import { t } from "../i18n";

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
    if (!options.dirty()) return true;
    const confirmed = await confirmAction({
      title: t("presentation.discard"),
      message: t("presentation.discardText"),
      confirmLabel: t("presentation.discardButton"),
      cancelLabel: t("presentation.keepEditing"),
      danger: true,
    });
    if (confirmed) options.discard();
    return confirmed;
  }

  onBeforeRouteLeave(mayLeave);
  onBeforeRouteUpdate((to, from) => sameSubject(to, from) || mayLeave());
}
