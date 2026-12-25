<script setup lang="ts">
import { PhArrowSquareOut } from "@phosphor-icons/vue";
import type { SessionDecisionRecord } from "@work-intelligence/core";
import { formatDate, formatRelative } from "../../utils/format";
import UiButton from "../ui/UiButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import AgentReviewVerdict from "./AgentReviewVerdict.vue";
import { t } from "../../i18n";

defineProps<{ decision: SessionDecisionRecord; projectName: string; reviewed?: boolean }>();
const emit = defineEmits<{ source: [] }>();
</script>

<template>
  <div class="pending-record">
    <div class="pending-record__labels">
      <UiLabel tone="attention">{{ t("knowledge.agentAutonomousDecisions") }}</UiLabel>
      <UiLabel v-if="decision.retiredAt" tone="neutral" data-testid="agent-decision-retired">{{
        t("knowledge.decisionNoLongerInSummary")
      }}</UiLabel>
    </div>
    <h2 class="pending-record__title">{{ decision.text }}</h2>
    <p class="pending-record__meta">
      {{ projectName }}
      <template v-if="decision.sessionCompletedAt">
        ·
        <time :datetime="decision.sessionCompletedAt" :title="formatDate(decision.sessionCompletedAt)">{{
          formatRelative(decision.sessionCompletedAt)
        }}</time>
      </template>
    </p>
    <AgentReviewVerdict
      v-if="reviewed"
      :verdict="decision.reviewStatus === 'pending' ? 'confirmed' : decision.reviewStatus"
      :reason="decision.reviewReason"
      :reviewed-at="decision.reviewedAt"
    />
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

.pending-record__labels {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.pending-record__title {
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.4;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.pending-record__meta {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* A long Session title wraps inside the button instead of widening the column. */
.pending-record__source {
  max-width: 100%;
  white-space: normal;
  text-align: start;
}
</style>
