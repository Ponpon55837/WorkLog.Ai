<script setup lang="ts">
import { PhArrowSquareOut, PhSealQuestion } from "@phosphor-icons/vue";
import type { SessionDecisionRecord } from "@work-intelligence/core";
import UiButton from "../ui/UiButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import AgentReviewVerdict from "./AgentReviewVerdict.vue";
import { t } from "../../i18n";

defineProps<{ decision: SessionDecisionRecord; reviewed?: boolean }>();
const emit = defineEmits<{ source: [] }>();
</script>

<template>
  <div class="pending-record">
    <p class="pending-record__kicker">
      <PhSealQuestion :size="18" aria-hidden="true" />{{ t("knowledge.pendingDecisionsGroup") }}
    </p>
    <h2 class="pending-record__title">{{ decision.text }}</h2>
    <p class="pending-record__lead">{{ t("knowledge.agentAutonomousDecisions") }}</p>
    <UiLabel v-if="decision.retiredAt" tone="neutral" data-testid="agent-decision-retired">{{
      t("knowledge.decisionNoLongerInSummary")
    }}</UiLabel>
    <AgentReviewVerdict
      v-if="reviewed"
      :verdict="decision.reviewStatus === 'pending' ? 'confirmed' : decision.reviewStatus"
      :reason="decision.reviewReason"
      :reviewed-at="decision.reviewedAt"
    />
    <h3>{{ t("knowledge.decisionSource") }}</h3>
    <UiButton
      class="pending-record__source"
      size="sm"
      variant="invisible"
      :icon="PhArrowSquareOut"
      @click="emit('source')"
      >{{ decision.sessionTitle ?? t("knowledge.openSourceSession") }}</UiButton
    >
  </div>
</template>

<style scoped>
.pending-record {
  display: grid;
  justify-items: start;
  gap: var(--space-3);
}

.pending-record__kicker {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.pending-record h3 {
  margin-top: var(--space-4);
  font-size: var(--text-lg);
  font-weight: 600;
}

.pending-record__title {
  font-size: var(--text-2xl);
  font-weight: 600;
  line-height: 1.4;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.pending-record__lead {
  margin: 0;
  color: var(--fg-muted);
}

/* A long Session title wraps inside the button instead of widening the column. */
.pending-record__source {
  max-width: 100%;
  white-space: normal;
  text-align: start;
}
</style>
