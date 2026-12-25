import { defineStore } from "pinia";
import { computed, ref } from "vue";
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

  /** The Session whose citations the open dialog shows; empty while no Session is being voided. */
  const impactSessionId = computed(() => (voidTarget.value?.type === "session" ? voidTarget.value.id : ""));
  const impactQuery = useQuery<SessionVoidImpactResult>({
    key: () => [...queryKeys.sessions.voidImpact, impactSessionId.value],
    enabled: () => Boolean(impactSessionId.value),
    // Read again each time the dialog opens: what cites the Session may have changed since.
    staleTime: 0,
    query: ({ signal }) => useApi().client.getSessionVoidImpact(impactSessionId.value, signal),
  });
  const impact = computed(() => {
    const result = impactQuery.data.value;
    return result?.outcome === "session_void_impact" ? result : undefined;
  });
  const impactFailed = computed(
    () => Boolean(impactQuery.error.value) || (impactQuery.data.value !== undefined && impact.value === undefined),
  );

  function $reset(): void {
    voidTarget.value = null;
    voidReason.value = "";
    voidSaving.value = false;
    voidError.value = "";
  }

  return { voidTarget, voidReason, voidSaving, voidError, impact, impactFailed, $reset };
});
