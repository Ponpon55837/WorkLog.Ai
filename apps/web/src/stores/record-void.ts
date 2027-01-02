import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type { SessionVoidImpactResult, VoidTargetType } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { queryKeys } from "./query-keys";

export type VoidTarget = { type: VoidTargetType | "diagram"; id: string; sessionId: string; title: string };

export const useRecordVoidStore = defineStore("record-void", () => {
  const voidTarget = ref<VoidTarget | null>(null);
  const voidReason = ref("");
  const voidSaving = ref(false);
  const voidError = ref("");
  /** The Sessions whose permanent deletion is being asked about or carried out. */
  const deletingSessionIds = ref<string[]>([]);

  /** Part of the query's key, so an opening never shows what an earlier one read: what cites the Session may have changed. */
  const opening = ref(0);
  /** The Session whose citations the open dialog shows; empty while no Session is being voided. */
  const impactSessionId = computed(() => (voidTarget.value?.type === "session" ? voidTarget.value.id : ""));
  const impactQuery = useQuery<SessionVoidImpactResult>({
    key: () => [...queryKeys.sessions.voidImpact, impactSessionId.value, opening.value],
    enabled: () => Boolean(impactSessionId.value),
    query: ({ signal }) => useApi().client.getSessionVoidImpact(impactSessionId.value, signal),
  });
  /** What this opening of the dialog has read; it stays while a change elsewhere has it read again. */
  const answer = computed(() => (impactQuery.error.value ? { outcome: "failed" as const } : impactQuery.data.value));
  const impact = computed(() => (answer.value?.outcome === "session_void_impact" ? answer.value : undefined));
  const impactFailed = computed(() => answer.value !== undefined && impact.value === undefined);

  function $reset(): void {
    voidTarget.value = null;
    voidReason.value = "";
    voidSaving.value = false;
    voidError.value = "";
    deletingSessionIds.value = [];
  }

  // Sync, so the key has changed before anything is drawn for the new target.
  watch(voidTarget, () => (opening.value += 1), { flush: "sync" });

  return { voidTarget, voidReason, voidSaving, voidError, deletingSessionIds, impact, impactFailed, $reset };
});
