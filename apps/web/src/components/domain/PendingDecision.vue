<script setup lang="ts">
import { PhSealQuestion } from "@phosphor-icons/vue";
import type { SessionDecisionRecord } from "@work-intelligence/core";
import { useSessionBrief } from "../../composables/useSessionBrief";
import type { RecordFact } from "../../utils/record-facts";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import AgentReviewVerdict from "./AgentReviewVerdict.vue";
import RecordFacts from "./RecordFacts.vue";
import { t } from "../../i18n";
import { PhCircleHalfFill } from "../ui/filledIcons";

const props = defineProps<{ decision: SessionDecisionRecord; facts: readonly RecordFact[]; reviewed?: boolean }>();
const emit = defineEmits<{ source: [] }>();

/** The work the decision came from; the decision can be answered whether or not this read succeeds. */
const source = useSessionBrief(() => props.decision.sessionId);
</script>

<template>
  <div class="pending-record">
    <p class="pending-record__kicker">
      <PhSealQuestion :size="18" aria-hidden="true" />{{ t("knowledge.pendingDecisionsGroup") }}
    </p>
    <h2 class="pending-record__title">{{ decision.text }}</h2>
    <p class="pending-record__lead">{{ t("knowledge.agentDecidedLead") }}</p>
    <RecordFacts :facts="facts" placement="under" />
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
    <p v-if="source.session.value" class="pending-record__summary" data-testid="decision-work-summary">
      {{ source.session.value.summary }}
    </p>
    <UiFlash v-else-if="source.failed.value" tone="attention">{{ t("knowledge.workSummaryUnavailable") }}</UiFlash>
    <UiSkeleton v-else variant="text" :count="3" />
    <UiButton class="pending-record__source" variant="link" @click="emit('source')">{{
      t("knowledge.readWholeWork", {
        title: source.session.value?.title ?? decision.sessionTitle ?? t("common.sourceSession"),
      })
    }}</UiButton>
    <template v-if="source.session.value?.verification?.gaps?.length">
      <h3>{{ t("knowledge.stillUnverified") }}</h3>
      <ul class="pending-record__gaps" data-testid="decision-work-gaps">
        <li v-for="(gap, index) in source.session.value.verification.gaps" :key="index">
          <PhCircleHalfFill :size="16" aria-hidden="true" /><span>{{ gap }}</span>
        </li>
      </ul>
    </template>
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
  font-weight: 500;
  line-height: 1.4;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.pending-record__lead {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-lg);
}

.pending-record__summary {
  line-height: 1.8;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

/* A long Session title wraps inside the button instead of widening the column. */
.pending-record__source {
  max-width: 100%;
  white-space: normal;
  text-align: start;
}

.pending-record__gaps {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-wrap: anywhere;
}

.pending-record__gaps li {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}

.pending-record__gaps svg {
  flex: none;
  color: var(--attention);
}
</style>
