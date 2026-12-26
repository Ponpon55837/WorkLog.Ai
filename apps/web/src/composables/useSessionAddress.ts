import { computed, watch } from "vue";
import { useRoute } from "vue-router";
import { router } from "../router";
import { useSessionsStore } from "../stores/sessions";
import { t } from "../i18n";

type Address = { session: string | null; evidence: string | null };

/**
 * Keeps `?session=` (and `?evidence=`, the attachment shown in it) and the open Session the same. It runs with the app
 * shell, before anything can open a Session, so a selection made before the lazily loaded panel mounts is never read as
 * "the address closed it". The address follows the selection; an address the user changes (a link, Back) opens that
 * Session at that attachment, and when it cannot open, the address goes back to what is still shown, so the address and
 * "Copy link" never name another one. With nothing chosen on show, the pages say why instead of showing a record nobody
 * asked for. A previewed Session is not written to the address.
 */
export function useSessionAddress(): void {
  const route = useRoute();
  const sessionsStore = useSessionsStore();
  const shown = computed<Address>(() => {
    const session = sessionsStore.previewing ? null : (sessionsStore.selectedDetail?.session.id ?? null);
    return { session, evidence: session ? (sessionsStore.evidenceFocus?.evidenceId ?? null) : null };
  });

  function queryValue(value: unknown): string | null {
    return typeof value === "string" ? value : null;
  }

  function writeAddress(address: Address): void {
    if (queryValue(route.query.session) === address.session && queryValue(route.query.evidence) === address.evidence)
      return;
    const query = { ...route.query };
    delete query.session;
    delete query.evidence;
    if (address.session) query.session = address.session;
    if (address.evidence) query.evidence = address.evidence;
    void router.replace({ query });
  }

  watch(
    () => route.path,
    () => (sessionsStore.refusal = ""),
  );
  watch(
    () => [queryValue(route.query.session), queryValue(route.query.evidence)] as const,
    async ([id, evidenceId]) => {
      if (id && (id !== shown.value.session || evidenceId !== shown.value.evidence)) {
        const outcome = await sessionsStore.openSessionDetail(id, evidenceId ? { evidenceId } : {});
        if (outcome !== "missing" && outcome !== "failed") return;
        if (!shown.value.session) {
          sessionsStore.dropPreview();
          sessionsStore.refusal =
            outcome === "missing" ? t("session.sessionNotFound") : t("session.couldNotLoadSessionDetails");
        }
        writeAddress(shown.value);
      } else if (!id && shown.value.session) {
        sessionsStore.dismissSessionDetail();
      }
    },
    { immediate: true },
  );
  watch(shown, writeAddress);
}
