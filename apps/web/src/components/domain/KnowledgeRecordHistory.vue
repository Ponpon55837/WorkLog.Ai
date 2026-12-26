<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from "vue";
import { PhArrowSquareOut, PhClockCounterClockwise } from "@phosphor-icons/vue";
import { storeToRefs } from "pinia";
import { useKnowledgeActions } from "../../composables/useKnowledge";
import { useKnowledgeStore } from "../../stores/knowledge";
import { useSessionsStore } from "../../stores/sessions";
import { formatDate, formatRelative } from "../../utils/format";
import { knowledgeAuditActionLabels } from "../../utils/labels";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { t } from "../../i18n";

/** Who reported on one Knowledge and how it changed; the page loads it for the record it shows. */
defineProps<{ knowledgeId: string }>();

const knowledgeStore = useKnowledgeStore();
const {
  knowledgeHistoryRecord,
  knowledgeHistory,
  knowledgeFeedback,
  knowledgeHistoryLoading,
  knowledgeHistoryError,
  knowledgeHistoryHasMore,
  knowledgeFeedbackHasMore,
  knowledgeFeedbackTotal,
  knowledgeHistoryPageLoading,
  knowledgeHistoryPageError,
} = storeToRefs(knowledgeStore);
const sessionsStore = useSessionsStore();
const { knowledgeAuditFields } = useKnowledgeActions();
const actionTone = { created: "success", updated: "accent", archived: "neutral", restored: "done" } as const;
const feedbackVisual = {
  applied: { tone: "success", label: t("knowledge.confirmedBySession") },
  manual_confirm: { tone: "done", label: t("knowledge.confirmedByHand") },
  contradicted: { tone: "danger", label: t("knowledge.contradictedBySession") },
} as const;

const root = useTemplateRef<HTMLElement>("root");

function openFeedbackSession(sessionId: string): void {
  void sessionsStore.openSessionDetail(sessionId, {
    failureMessage: t("knowledge.couldNotLoadTheSessionThatConfirmedOr"),
  });
}

/** The section asked for while the history was still on its way; it is opened once it is there. */
let wanted: "feedback" | "history" | undefined;

async function openWanted(): Promise<void> {
  await nextTick();
  const details = wanted && root.value?.querySelector<HTMLDetailsElement>(`[data-section="${wanted}"]`);
  if (!details) return;
  wanted = undefined;
  details.open = true;
  details.scrollIntoView?.({ block: "nearest" });
  details.querySelector("summary")?.focus();
}

async function reveal(section: "feedback" | "history"): Promise<void> {
  wanted = section;
  await openWanted();
}

watch([knowledgeHistoryLoading, knowledgeFeedback, knowledgeHistory], openWanted);

defineExpose({ reveal });
</script>

<template>
  <div
    v-if="knowledgeHistoryRecord?.id === knowledgeId || knowledgeHistoryLoading || knowledgeHistoryError"
    ref="root"
    class="history"
    data-testid="knowledge-record-history"
  >
    <UiDisclosure
      v-if="!knowledgeHistoryLoading && knowledgeFeedback.length > 0"
      data-section="feedback"
      :title="t('knowledge.confirmationsAndContradictions')"
      :count="knowledgeFeedbackTotal"
      :hint="t('knowledge.recordsFromSessionsThatReported')"
    >
      <ul class="history__feedback-list" data-testid="knowledge-feedback">
        <li
          v-for="entry in knowledgeFeedback"
          :key="entry.id"
          :class="{ 'history__feedback-withdrawn': entry.reversedAt }"
          :data-withdrawn="entry.reversedAt ? 'true' : undefined"
        >
          <UiLabel :tone="feedbackVisual[entry.kind].tone">{{ feedbackVisual[entry.kind].label }}</UiLabel>
          <template v-if="entry.reversedAt">
            <UiLabel tone="neutral">{{ t("knowledge.confirmationWithdrawn") }}</UiLabel>
            <time :datetime="entry.reversedAt" :title="formatDate(entry.reversedAt)">{{
              formatRelative(entry.reversedAt)
            }}</time>
          </template>
          <UiButton
            v-if="entry.sessionId"
            size="sm"
            variant="invisible"
            :icon="PhArrowSquareOut"
            @click="openFeedbackSession(entry.sessionId)"
            >{{ entry.sessionTitle ?? `Session ${entry.sessionId.slice(0, 8)}` }}</UiButton
          >
          <time :datetime="entry.occurredAt" :title="formatDate(entry.occurredAt)">{{
            formatRelative(entry.occurredAt)
          }}</time>
        </li>
      </ul>
      <UiButton
        v-if="knowledgeFeedbackHasMore"
        size="sm"
        variant="invisible"
        data-testid="knowledge-feedback-more"
        :disabled="knowledgeHistoryPageLoading"
        @click="knowledgeStore.loadMoreKnowledgeHistory('feedback')"
        >{{ t("knowledge.loadMoreFeedback") }}</UiButton
      >
    </UiDisclosure>
    <UiDisclosure
      data-section="history"
      :title="t('knowledge.changeHistory')"
      :count="knowledgeHistoryLoading ? undefined : knowledgeHistory.length"
    >
      <p class="history__note">{{ t("knowledge.showsTheBeforeAndAfter") }}</p>
      <UiSkeleton v-if="knowledgeHistoryLoading" variant="text" :count="4" />
      <UiFlash v-else-if="knowledgeHistoryError" tone="danger">{{ knowledgeHistoryError }}</UiFlash>
      <UiEmptyState
        v-else-if="knowledgeHistory.length === 0"
        compact
        :icon="PhClockCounterClockwise"
        :title="t('knowledge.noChangeHistory')"
        :description="t('knowledge.thisKnowledgeMayPredateAudit')"
      />
      <ul v-else class="history__list" :aria-label="t('knowledge.knowledgeChangeHistoryList')">
        <li v-for="entry in knowledgeHistory" :key="entry.id" class="history__entry">
          <div class="history__entry-head">
            <UiLabel :tone="actionTone[entry.action]">{{ knowledgeAuditActionLabels[entry.action] }}</UiLabel>
            <span class="history__fields">{{ knowledgeAuditFields(entry) }}</span>
            <time :datetime="entry.occurredAt" :title="formatDate(entry.occurredAt)">{{
              formatRelative(entry.occurredAt)
            }}</time>
          </div>
          <div class="history__snapshots">
            <div v-if="entry.before" class="history__snapshot">
              <span class="history__snapshot-label">{{ t("knowledge.before") }}</span>
              <strong>{{ entry.before.title }}</strong>
              <p>{{ entry.before.body }}</p>
            </div>
            <div class="history__snapshot history__snapshot--after">
              <span class="history__snapshot-label">{{
                entry.before ? t("knowledge.after") : t("knowledge.initialContent")
              }}</span>
              <strong>{{ entry.after.title }}</strong>
              <p>{{ entry.after.body }}</p>
            </div>
          </div>
        </li>
      </ul>
      <UiFlash v-if="knowledgeHistoryPageError" tone="danger">{{ knowledgeHistoryPageError }}</UiFlash>
      <UiButton
        v-if="!knowledgeHistoryLoading && !knowledgeHistoryError && knowledgeHistoryHasMore"
        class="history__more"
        size="sm"
        variant="invisible"
        data-testid="knowledge-history-more"
        :disabled="knowledgeHistoryPageLoading"
        @click="knowledgeStore.loadMoreKnowledgeHistory('history')"
        >{{ t("knowledge.loadMoreHistory") }}</UiButton
      >
    </UiDisclosure>
  </div>
</template>

<style scoped>
.history {
  margin-top: var(--space-4);
}

/* What was recorded about the Knowledge reads as folds under it, not as cards. */
.history :deep(.ui-disclosure) {
  border: 0;
}

.history :deep(summary) {
  flex-wrap: wrap;
  padding-inline: 0;
  border-bottom: 0;
  background: none;
}

.history__note {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.history__feedback-list {
  display: grid;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.history__feedback-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
}

.history__feedback-list time {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.history__feedback-list li > time:last-child {
  margin-inline-start: auto;
}

.history__feedback-withdrawn {
  color: var(--fg-muted);
}

.history__more {
  margin-top: var(--space-2);
}

.history__list {
  display: grid;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.history__entry-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.history__fields {
  flex: 1;
}

.history__snapshots {
  display: grid;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.history__snapshot {
  display: grid;
  gap: var(--space-1);
  padding: var(--space-3);
  border: 1px solid var(--border-muted);
  border-radius: var(--radius);
  font-size: var(--text-sm);
}

.history__snapshot--after {
  border-color: var(--border);
}

.history__snapshot-label {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.history__snapshot p {
  color: var(--fg-muted);
  white-space: pre-line;
}
</style>
