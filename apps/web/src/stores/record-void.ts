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
  /** What this opening of the dialog has read: nothing while it asks, whatever the last opening read. */
  const answer = computed(() => {
    if (impactQuery.asyncStatus.value === "loading") return undefined;
    return impactQuery.error.value ? { outcome: "failed" as const } : impactQuery.data.value;
  });
  const impact = computed(() => (answer.value?.outcome === "session_void_impact" ? answer.value : undefined));
  const impactFailed = computed(() => answer.value !== undefined && impact.value === undefined);

  function $reset(): void {
    voidTarget.value = null;
    voidReason.value = "";
    voidSaving.value = false;
    voidError.value = "";
  }

  return { voidTarget, voidReason, voidSaving, voidError, impact, impactFailed, $reset };
});
