<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { PhClockCounterClockwise } from "@phosphor-icons/vue";
import { useHotspotSessionsStore } from "../../stores/hotspot-sessions";
import { formatDate, formatShortDay } from "../../utils/format";
import { rowVerificationVisual } from "../../utils/status";
import UiButton from "../ui/UiButton.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSidePanel from "../ui/UiSidePanel.vue";
import UiSidePanelHeader from "../ui/UiSidePanelHeader.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import PendingNotice from "./PendingNotice.vue";
import StatusLabel from "./StatusLabel.vue";
import { nothingListed } from "../../utils/nothing-listed";
import { t } from "../../i18n";

const emit = defineEmits<{ "open-session": [sessionId: string] }>();

const store = useHotspotSessionsStore();
const { target, sessions, pending, loading, error, hasMore, checkedNothing, loadingMore, pageError } =
  storeToRefs(store);

const period = computed(() => {
  const from = target.value?.from;
  return from ? t("graph.completedSince", { from }) : t("graph.allTime");
});
// With nothing listed, only an index that has read what it can may say there are none.
const unsettled = computed(() => pending.value !== undefined && pending.value !== "skipped");

function openSession(sessionId: string): void {
  // The Session panel is also a modal side panel; close this one so focus moves cleanly.
  store.close();
  emit("open-session", sessionId);
}
</script>

<template>
  <UiSidePanel
    :open="Boolean(target)"
    :label="t('graph.hotspotWorkRecords')"
    :width="560"
    storage-key="hotspot-sessions"
    @close="store.close"
  >
    <template #header>
      <UiSidePanelHeader
        :title="target?.path ?? ''"
        :close-label="t('graph.closeHotspotWorkRecords')"
        @close="store.close"
      >
        <p v-if="target" class="hotspot-sessions__meta" data-testid="hotspot-sessions-meta">
          <span>{{ target.projectName }}</span>
          <span>{{ period }}</span>
          <span>{{ t("graph.sessions", { sessionCount: target.sessionCount }) }}</span>
        </p>
      </UiSidePanelHeader>
    </template>

    <div class="hotspot-sessions" data-testid="hotspot-sessions">
      <PendingNotice v-if="pending" :reason="pending" />
      <UiSkeleton v-if="loading" variant="text" :count="4" :label="t('graph.loadingHotspotSessions')" />
      <UiFlash v-else-if="error" tone="danger">
        {{ error }}
        <UiButton variant="link" @click="store.reload">{{ t("common.retry") }}</UiButton>
      </UiFlash>
      <UiEmptyState
        v-else-if="nothingListed({ rows: sessions.length, read: !hasMore && !unsettled })"
        compact
        :icon="PhClockCounterClockwise"
        :title="t('graph.noHotspotWorkRecords')"
        :description="t('graph.onceSessionsRecordChangedFiles')"
      />
      <ul v-else-if="sessions.length > 0" class="hotspot-sessions__list">
        <li v-for="session in sessions" :key="session.id" data-testid="hotspot-session">
          <UiButton variant="link" @click="openSession(session.id)">{{ session.title }}</UiButton>
          <StatusLabel :status="rowVerificationVisual(session)" :show-icon="false" />
          <time :datetime="session.completedAt" :title="formatDate(session.completedAt)">{{
            formatShortDay(session.completedAt)
          }}</time>
        </li>
      </ul>
      <p v-if="checkedNothing" class="hotspot-sessions__note">{{ t("common.checkedRowsHeldNothing") }}</p>
      <UiFlash v-if="pageError" tone="danger">{{ pageError }}</UiFlash>
      <UiButton
        v-if="hasMore"
        size="sm"
        data-testid="hotspot-sessions-more"
        :loading="loadingMore"
        @click="store.loadMore"
        >{{ t("graph.loadMoreWorkRecords") }}</UiButton
      >
    </div>
  </UiSidePanel>
</template>

<style scoped>
.hotspot-sessions {
  display: grid;
  gap: var(--space-3);
  justify-items: start;
}

.hotspot-sessions__meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-3);
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.hotspot-sessions__list {
  display: grid;
  gap: var(--space-2);
  width: 100%;
  margin: 0;
  padding: 0;
  list-style: none;
}

.hotspot-sessions__list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
}

.hotspot-sessions__list time,
.hotspot-sessions__note {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
