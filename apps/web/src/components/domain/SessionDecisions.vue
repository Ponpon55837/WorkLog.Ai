<script setup lang="ts">
import { PhCheck, PhCheckCircle, PhSealQuestion, PhXCircle } from "@phosphor-icons/vue";
import type { SessionDecisionRecord } from "@work-intelligence/core";
import { useDecisionReview } from "../../composables/useDecisionReview";
import UiButton from "../ui/UiButton.vue";
import VirtualList from "../VirtualList.vue";
import { t } from "../../i18n";

/** The decisions of a record: who made each, where it stands, and the review of an Agent's own one. */
const props = defineProps<{ decisions: SessionDecisionRecord[]; projectRoot: string }>();

const { isReviewing, review } = useDecisionReview();

function originLabel(origin: string): string {
  if (origin === "user_requested") return t("session.requestedByYou");
  if (origin === "agent_autonomous") return t("session.agentSOwnChoice");
  return t("session.sourceNotMarked");
}

function statusOf(item: SessionDecisionRecord) {
  const visuals = {
    pending: { icon: PhSealQuestion, tone: "attention", label: t("session.decisionPending") },
    confirmed: { icon: PhCheck, tone: "plain", label: t("common.confirmed") },
    rejected: { icon: PhXCircle, tone: "danger", label: t("session.decisionOverturned") },
    promoted: { icon: PhCheckCircle, tone: "done", label: t("session.turnedIntoKnowledge") },
  };
  return visuals[item.reviewStatus];
}

/** Only an Agent's own choice waits for a person. */
function awaitsReview(item: SessionDecisionRecord): boolean {
  return item.origin === "agent_autonomous" && item.reviewStatus === "pending";
}
</script>

<template>
  <VirtualList
    :items="props.decisions"
    :item-key="(item) => item.id"
    :enabled="props.decisions.length > 4"
    :estimate-item-height="96"
    max-height="min(38vh, 360px)"
    :label="t('session.sessionDecisionsAndSourcesList')"
  >
    <template #default="{ item, index }">
      <div :class="['session-decisions__item', { 'is-next': index > 0 }]" data-testid="session-decision">
        <strong>{{ item.text }}</strong>
        <p class="session-decisions__by">
          <span>{{ originLabel(item.origin) }}</span>
          <span :class="['session-decisions__status', `is-${statusOf(item).tone}`]">
            <component :is="statusOf(item).icon" :size="16" aria-hidden="true" />{{ statusOf(item).label }}
          </span>
        </p>
        <div v-if="awaitsReview(item)" class="session-decisions__actions">
          <UiButton
            variant="primary"
            size="lg"
            :disabled="isReviewing(item.id)"
            @click="review(item, 'confirmed', projectRoot)"
            >{{ t("common.confirm") }}</UiButton
          >
          <UiButton size="lg" :disabled="isReviewing(item.id)" @click="review(item, 'rejected', projectRoot)">{{
            t("session.overturn")
          }}</UiButton>
        </div>
      </div>
    </template>
  </VirtualList>
</template>

<style scoped>
.session-decisions__item {
  overflow-wrap: anywhere;
}

.session-decisions__item.is-next {
  padding-top: var(--space-6);
}

.session-decisions__item strong {
  display: block;
  font-size: var(--text-lg);
  font-weight: 500;
  line-height: 1.5;
}

.session-decisions__by {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-4);
  margin-top: var(--space-1);
  color: var(--fg-muted);
}

.session-decisions__status {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-weight: 500;
}

.session-decisions__status.is-attention {
  color: var(--attention);
}
.session-decisions__status.is-danger {
  color: var(--danger);
}
.session-decisions__status.is-done {
  color: var(--done);
}

.session-decisions__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-3);
}
</style>
