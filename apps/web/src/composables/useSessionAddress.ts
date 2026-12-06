import { computed, watch } from "vue";
import { useRoute } from "vue-router";
import { router } from "../router";
import { useSessionsStore } from "../stores/sessions";

/**
 * Keeps `?session=` and the open Session the same one. It runs with the app shell, before anything can open a
 * Session, so a selection made before the lazily loaded panel mounts is never read as "the address closed it". The
 * address follows the selection; an address the user changes (a link, Back) opens that Session, and when it cannot
 * open, the address goes back to the Session still shown, so the address and "Copy link" never name another one.
 */
export function useSessionAddress(): void {
  const route = useRoute();
  const sessionsStore = useSessionsStore();
  const shownId = computed(() => sessionsStore.selectedDetail?.session.id ?? null);

  function writeAddress(id: string | null): void {
    if ((route.query.session ?? null) === id) return;
    const query = { ...route.query };
    if (id) query.session = id;
    else delete query.session;
    void router.replace({ query });
  }

  watch(
    () => route.query.session,
    async (id) => {
      if (typeof id === "string" && id !== shownId.value) {
        const outcome = await sessionsStore.openSessionDetail(id);
        if (outcome === "missing" || outcome === "failed") writeAddress(shownId.value);
      } else if (!id && shownId.value) {
        sessionsStore.closeSessionDetail();
      }
    },
    { immediate: true },
  );
  watch(shownId, writeAddress);
}
