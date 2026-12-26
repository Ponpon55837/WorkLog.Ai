<script setup lang="ts">
import { computed } from "vue";
import { ExternalLink, History } from "lucide-vue-next";
import { storeToRefs } from "pinia";
import { useKnowledgeActions } from "../../composables/useKnowledge";
import { useKnowledgeStore } from "../../stores/knowledge";
import { useSessionsStore } from "../../stores/sessions";
import { formatDate, formatRelative } from "../../utils/format";
import { laterChangeNotes } from "../../utils/knowledge-trust";
import { knowledgeAuditActionLabels } from "../../utils/labels";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSidePanel from "../ui/UiSidePanel.vue";
import UiSidePanelHeader from "../ui/UiSidePanelHeader.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import VirtualList from "../VirtualList.vue";
import PendingNotice from "./PendingNotice.vue";
import { t } from "../../i18n";

const { knowledgeHistoryItem, closeKnowledgeHistory, knowledgeAuditFields } = useKnowledgeActions();
const knowledgeStore = useKnowledgeStore();
const {
  openedKnowledge,
  openedKnowledgePending,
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
const actionTone = { created: "success", updated: "accent", archived: "neutral", restored: "done" } as const;
const feedbackVisual = {
  applied: { tone: "success", label: t("knowledge.confirmedBySession") },
  manual_confirm: { tone: "done", label: t("knowledge.confirmedByHand") },
  contradicted: { tone: "danger", label: t("knowledge.contradictedBySession") },
} as const;

const laterChanges = computed(() => (openedKnowledge.value ? laterChangeNotes(openedKnowledge.value) : []));

function openFeedbackSession(sessionId: string): void {
  // The Session panel is also a modal side panel; close this one so focus moves cleanly.
  closeKnowledgeHistory();
  void sessionsStore.openSessionDetail(sessionId, {
    failureMessage: t("knowledge.couldNotLoadTheSessionThatConfirmedOr"),
  });
}
</script>

<template>
  <UiSidePanel
    :open="Boolean(knowledgeHistoryItem)"
    :label="t('knowledge.knowledgeChangeHistory')"
    :width="640"
    storage-key="knowledge-history"
    @close="closeKnowledgeHistory"
  >
    <template #header>
      <UiSidePanelHeader
        :title="knowledgeHistoryItem?.title ?? ''"
        :close-label="t('knowledge.closeKnowledgeChangeHistory')"
        @close="closeKnowledgeHistory"
      >
        <p class="history__note">{{ t("knowledge.showsTheBeforeAndAfter") }}</p>
        <p v-for="note in laterChanges" :key="note" class="history__note" data-testid="knowledge-later-changes">
          {{ note }}
        </p>
      </UiSidePanelHeader>
    </template>

    <PendingNotice v-if="openedKnowledgePending" :reason="openedKnowledgePending" staleness />
    <UiFlash v-if="knowledgeHistoryItem?.status === 'archived'" class="history__archived">{{
      t("knowledge.knowledgeIsArchived")
    }}</UiFlash>
    <UiDisclosure
      v-if="!knowledgeHistoryLoading && knowledgeFeedback.length > 0"
      class="history__feedback"
      :title="t('knowledge.confirmationsAndContradictions')"
      :count="knowledgeFeedbackTotal"
      :hint="t('knowledge.recordsFromSessionsThatReported')"
      open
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
            :icon="ExternalLink"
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
    <UiSkeleton v-if="knowledgeHistoryLoading" variant="text" :count="4" />
    <UiFlash v-else-if="knowledgeHistoryError" tone="danger">{{ knowledgeHistoryError }}</UiFlash>
    <UiEmptyState
      v-else-if="knowledgeHistory.length === 0"
      compact
      :icon="History"
      :title="t('knowledge.noChangeHistory')"
      :description="t('knowledge.thisKnowledgeMayPredateAudit')"
    />
    <VirtualList
      v-else
      class="history__list"
      :items="knowledgeHistory"
      :enabled="true"
      :estimate-item-height="320"
      max-height="min(64vh, 680px)"
      :label="t('knowledge.knowledgeChangeHistoryList')"
    >
      <template #default="{ item: entry }">
        <article class="history__entry">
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
        </article>
      </template>
    </VirtualList>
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
  </UiSidePanel>
</template>

<style scoped>
.history__note {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.history__archived,
.history__feedback {
  margin-bottom: var(--space-3);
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
  font-size: var(--text-xs);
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
  margin: 0;
  padding: 0;
}

.history__list :deep(.virtual-list-item) {
  padding-block: var(--space-2);
}

.history__entry-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-xs);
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
  font-size: var(--text-xs);
}

.history__snapshot p {
  color: var(--fg-muted);
  white-space: pre-line;
}
</style>
