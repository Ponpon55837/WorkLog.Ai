<script setup lang="ts">
import { computed } from "vue";
import { PhCheck, PhCheckCircle, PhSealQuestion, PhXCircle } from "@phosphor-icons/vue";
import type { SessionDecisionRecord } from "@work-intelligence/core";
import { useDecisionReview } from "../../composables/useDecisionReview";
import { decisionStanding } from "../../utils/decision-follow-up";
import { decisionOriginLabel } from "../../utils/labels";
import UiButton from "../ui/UiButton.vue";
import DecisionFollowUp from "./DecisionFollowUp.vue";
import { t } from "../../i18n";

/** The decisions of a record: who made each, where it stands, and the review of an Agent's own one. */
const props = defineProps<{ decisions: SessionDecisionRecord[]; projectRoot: string }>();

const { isReviewing, review } = useDecisionReview();

const rows = computed(() => props.decisions.map((item) => ({ item, standing: decisionStanding(item) })));

function statusOf(item: SessionDecisionRecord) {
  const visuals = {
    pending: { icon: PhSealQuestion, tone: "attention", label: t("session.decisionPending") },
    confirmed: { icon: PhCheck, tone: "plain", label: t("common.confirmed") },
    rejected: { icon: PhXCircle, tone: "danger", label: t("status.decisionOverturned") },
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
  <!-- A record holds at most 20: the page scrolls, so the list does not scroll inside it. -->
  <ul class="session-decisions" :aria-label="t('session.sessionDecisionsAndSourcesList')">
    <li
      v-for="{ item, standing } in rows"
      :key="item.id"
      class="session-decisions__item"
      data-testid="session-decision"
    >
      <strong>{{ item.text }}</strong>
      <p class="session-decisions__by">
        <span>{{ decisionOriginLabel(item.origin) }}</span>
        <DecisionFollowUp v-if="standing" :standing="standing" />
        <span v-else :class="['session-decisions__status', `is-${statusOf(item).tone}`]">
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
    </li>
  </ul>
</template>

<style scoped>
.session-decisions {
  margin: 0;
  padding: 0;
  list-style: none;
}

.session-decisions__item {
  overflow-wrap: anywhere;
}

.session-decisions__item + .session-decisions__item {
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
