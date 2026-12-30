<script setup lang="ts">
import { PhSealQuestion } from "@phosphor-icons/vue";
import type { SessionDecisionRecord } from "@work-intelligence/core";
import { useSessionBrief } from "../../composables/useSessionBrief";
import type { RecordFact } from "../../utils/record-facts";
import { decisionVerdictKind } from "../../utils/status";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import AgentReviewVerdict from "./AgentReviewVerdict.vue";
import RecordFacts from "./RecordFacts.vue";
import WorkPoint from "./WorkPoint.vue";
import { t } from "../../i18n";
import { PhCircleHalfFill } from "../ui/filledIcons";

const props = defineProps<{ decision: SessionDecisionRecord; facts: readonly RecordFact[]; reviewed?: boolean }>();
const emit = defineEmits<{ source: [] }>();

/** The work the decision came from; the decision can be answered whether or not this read succeeds. */
const source = useSessionBrief(() => props.decision.sessionId);
</script>

<template>
  <div class="pending-record">
    <div class="reader-head">
      <p class="reader-kicker"><PhSealQuestion :size="18" aria-hidden="true" />{{ t("attention.kinds.decision") }}</p>
      <h2 class="reader-title reader-title--major pending-record__title">{{ decision.text }}</h2>
    </div>
    <p class="reader-lead pending-record__lead">{{ t("knowledge.agentDecidedLead") }}</p>
    <UiLabel v-if="decision.retiredAt" tone="neutral" data-testid="agent-decision-retired">{{
      t("knowledge.decisionNoLongerInSummary")
    }}</UiLabel>
    <AgentReviewVerdict
      v-if="reviewed"
      :verdict="decisionVerdictKind(decision.reviewStatus)"
      :reason="decision.reviewReason"
      :reviewed-at="decision.reviewedAt"
    />
    <section class="reader-section">
      <h3>{{ t("knowledge.decisionSource") }}</h3>
      <p v-if="source.session.value" class="reader-text pending-record__summary" data-testid="decision-work-summary">
        {{ source.session.value.summary }}
      </p>
      <UiFlash v-else-if="source.failed.value" tone="attention">{{ t("knowledge.workSummaryUnavailable") }}</UiFlash>
      <UiSkeleton v-else variant="text" :count="3" />
      <UiButton
        class="reader-cite"
        variant="link"
        :data-held="!source.session.value && !source.failed.value"
        @click="emit('source')"
        >{{
          t("knowledge.readWholeWork", {
            title: source.session.value?.title ?? decision.sessionTitle ?? t("common.sourceSession"),
          })
        }}</UiButton
      >
    </section>
    <section v-if="source.session.value?.verification?.gaps?.length" class="reader-section">
      <h3>{{ t("knowledge.stillUnverified") }}</h3>
      <ul class="reader-points" data-testid="decision-work-gaps">
        <li v-for="(gap, index) in source.session.value.verification.gaps" :key="index">
          <WorkPoint :icon="PhCircleHalfFill" tone="attention">{{ gap }}</WorkPoint>
        </li>
      </ul>
    </section>
    <RecordFacts :facts="facts" placement="under" />
  </div>
</template>

<style scoped>
.pending-record__title {
  white-space: pre-wrap;
}

.pending-record__lead {
  color: var(--fg-muted);
}

.pending-record__summary {
  white-space: pre-line;
  overflow-wrap: anywhere;
}
</style>
