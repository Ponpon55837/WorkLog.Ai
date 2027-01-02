<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, useTemplateRef } from "vue";
import { storeToRefs } from "pinia";
import { PhClockCounterClockwise, PhEye } from "@phosphor-icons/vue";
import GrowingListFoot from "./GrowingListFoot.vue";
import ProjectFilterSelect from "./ProjectFilterSelect.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiCounter from "../ui/UiCounter.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiButton from "../ui/UiButton.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { useFirstNewRow } from "../../composables/useFirstNewRow";
import { rowsQuery } from "../../composables/useGrowingList";
import { stringQuery, useRouteQuery } from "../../composables/useRouteQuery";
import { useAgentReadsStore } from "../../stores/agent-reads";
import { useSessionsStore } from "../../stores/sessions";
import { formatCharacters, formatMilliseconds, formatDayTime } from "../../utils/format";
import { agentClientName, agentReadActionKey } from "../../utils/agent-reads";
import { nothingListed } from "../../utils/nothing-listed";
import { t, type MessageKey } from "../../i18n";

const agentReadsStore = useAgentReadsStore();
const {
  projectId,
  agent,
  rows,
  foot,
  reads,
  agentOptions,
  loaded,
  settled,
  error,
  toolStats,
  statsLoaded,
  statsError,
} = storeToRefs(agentReadsStore);
const { openSessionDetail } = useSessionsStore();

// Codes come from the MCP read wrapper; an unknown code is shown as stored.
const errorLabelKeys: Readonly<Record<string, MessageKey>> = {
  invalid_input: "systemStatus.agentReadsErrorInvalidInput",
  database_busy: "systemStatus.agentReadsErrorDatabaseBusy",
  restart_required: "systemStatus.agentReadsErrorRestartRequired",
  internal_error: "systemStatus.agentReadsErrorInternal",
};

useRouteQuery("readsProject", projectId, stringQuery());
useRouteQuery("readsAgent", agent, stringQuery());
useRouteQuery("readsRows", rows, rowsQuery());
const newRows = useFirstNewRow(() => reads.value.map((read) => read.id), focusRead);

const readsList = useTemplateRef("readsList");

const hasErrors = computed(() => toolStats.value.some((stat) => stat.errorCount > 0));
const agentFilterOptions = computed(() => [
  { value: "", label: t("systemStatus.agentReadsAllAgents") },
  ...agentOptions.value.map((name) => ({ value: name, label: agentClientName(name) })),
]);

function actionLabel(tool: string): string {
  return t(agentReadActionKey(tool));
}

function errorLabel(code: string): string {
  const key = errorLabelKeys[code];
  return key ? t(key) : t("systemStatus.agentReadsErrorOther", { code });
}

function milliseconds(value: number | null): string {
  return value === null ? "—" : formatMilliseconds(value);
}

function characters(value: number | null): string {
  return value === null ? "—" : formatCharacters(value);
}

/** A read is no button, so its row takes the focus itself. */
function focusRead(id: string): void {
  readsList.value?.querySelector<HTMLElement>(`[data-read-id="${CSS.escape(id)}"]`)?.focus();
}

function loadMore(): void {
  newRows.expect();
  void agentReadsStore.loadMore();
}

function openSession(sessionId: string): void {
  void openSessionDetail(sessionId, { failureMessage: t("systemStatus.agentReadsCouldNotOpenSession") });
}

onMounted(() => agentReadsStore.setListActive(true));
onBeforeUnmount(() => agentReadsStore.setListActive(false));
</script>

<template>
  <section class="agent-reads" data-testid="agent-reads">
    <div class="agent-reads__filters">
      <ProjectFilterSelect v-model="projectId" :all-label="t('systemStatus.agentReadsAllProjects')" />
      <UiSelect
        v-model="agent"
        :options="agentFilterOptions"
        :label="t('systemStatus.agentReadsAgentFilter')"
        size="sm"
      />
    </div>

    <!-- No reads yet: the list's empty state already says so, so the stats section stays hidden. -->
    <div
      v-if="statsError || !statsLoaded || toolStats.length > 0"
      class="manage-section"
      role="group"
      data-testid="agent-read-stats"
      :aria-label="t('systemStatus.agentReadStatsTitle')"
    >
      <UiFlash v-if="statsError" tone="danger" :title="t('systemStatus.agentReadStatsCouldNotLoad')">
        {{ statsError }}
        <template #actions
          ><UiButton size="sm" @click="agentReadsStore.reloadStats">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <UiSkeleton v-else-if="!statsLoaded" :count="2" :label="t('systemStatus.agentReadStatsLoading')" />
      <template v-else>
        <div class="agent-reads__stats-scroll">
          <table class="agent-reads__stats-table">
            <thead>
              <tr>
                <th scope="col">{{ t("systemStatus.agentReadStatsTool") }}</th>
                <th scope="col" class="is-numeric">{{ t("systemStatus.agentReadStatsCount") }}</th>
                <th scope="col" class="is-numeric">{{ t("systemStatus.agentReadStatsP50") }}</th>
                <th scope="col" class="is-numeric">{{ t("systemStatus.agentReadStatsResponseP50") }}</th>
                <th v-if="hasErrors" scope="col" class="is-numeric">{{ t("systemStatus.agentReadStatsErrors") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="stat in toolStats" :key="stat.tool">
                <th scope="row" :title="stat.tool">{{ actionLabel(stat.tool) }}</th>
                <td class="is-numeric">{{ stat.count }}</td>
                <td class="is-numeric">{{ milliseconds(stat.p50Ms) }}</td>
                <td class="is-numeric">{{ characters(stat.responseChars.p50) }}</td>
                <td v-if="hasErrors" :class="['is-numeric', { 'is-danger': stat.errorCount > 0 }]">
                  {{ stat.errorCount }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <UiDisclosure flat :title="t('systemStatus.agentReadStatsMore')">
          <p class="manage-note">{{ t("systemStatus.agentReadStatsHint") }}</p>
          <div class="agent-reads__stats-scroll">
            <table class="agent-reads__stats-table">
              <thead>
                <tr>
                  <th scope="col">{{ t("systemStatus.agentReadStatsTool") }}</th>
                  <th scope="col" class="is-numeric">{{ t("systemStatus.agentReadStatsP95") }}</th>
                  <th scope="col" class="is-numeric">{{ t("systemStatus.agentReadStatsResponseP95") }}</th>
                  <th scope="col" class="is-numeric">{{ t("systemStatus.agentReadStatsResponseTotal") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="stat in toolStats" :key="stat.tool">
                  <th scope="row">{{ actionLabel(stat.tool) }}</th>
                  <td class="is-numeric">{{ milliseconds(stat.p95Ms) }}</td>
                  <td class="is-numeric">{{ characters(stat.responseChars.p95) }}</td>
                  <td class="is-numeric">
                    {{ stat.responseChars.count > 0 ? characters(stat.responseChars.total) : "—" }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </UiDisclosure>
      </template>
    </div>

    <div class="manage-section">
      <h2>
        {{ t("systemStatus.agentReadsRecent") }}
        <UiCounter v-if="loaded && foot.total !== undefined" :count="foot.total" />
      </h2>
      <UiFlash v-if="error" tone="danger" :title="t('systemStatus.agentReadsCouldNotLoad')">
        {{ error }}
        <template #actions
          ><UiButton size="sm" @click="agentReadsStore.reload">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <UiSkeleton v-else-if="!settled && reads.length === 0" :count="4" :label="t('systemStatus.agentReadsLoading')" />
      <UiEmptyState
        v-else-if="nothingListed({ rows: reads.length, read: settled })"
        compact
        :icon="PhEye"
        :title="t('systemStatus.agentReadsEmptyTitle')"
        :description="t('systemStatus.agentReadsEmptyHint')"
      />
      <div
        v-else
        ref="readsList"
        class="agent-reads__list"
        data-testid="agent-reads-list"
        tabindex="0"
        :aria-label="t('systemStatus.agentReadsTitle')"
      >
        <UiBoxRow v-for="read in reads" :key="read.id" :data-read-id="read.id" tabindex="-1">
          <template #leading><PhClockCounterClockwise :size="16" aria-hidden="true" /></template>
          <template #title>
            <span :title="read.tool">{{ actionLabel(read.tool) }}</span>
          </template>
          <template v-if="read.errorCode" #labels>
            <UiLabel tone="danger">{{ errorLabel(read.errorCode) }}</UiLabel>
          </template>
          <template #trailing>
            <time class="agent-reads__time" :datetime="read.at">{{ formatDayTime(read.at) }}</time>
          </template>
          <div class="agent-reads__facts">
            <span>{{
              read.agentClient ? agentClientName(read.agentClient) : t("systemStatus.agentReadsUnknownAgent")
            }}</span>
            <span>{{ read.projectName ?? t("systemStatus.agentReadsNoProject") }}</span>
            <span>{{ t("systemStatus.agentReadsReturned", { count: read.returnedCount }) }}</span>
            <span v-if="read.durationMs !== undefined">{{
              t("systemStatus.agentReadsDuration", { value: formatMilliseconds(read.durationMs) })
            }}</span>
            <span v-if="read.responseChars !== undefined">{{
              t("systemStatus.agentReadsResponseSize", { value: formatCharacters(read.responseChars) })
            }}</span>
          </div>
          <div v-if="read.sessionIds.length > 0 || read.knowledgeIds.length > 0" class="agent-reads__ids">
            <button
              v-for="sessionId in read.sessionIds"
              :key="sessionId"
              type="button"
              class="agent-reads__id"
              :title="t('systemStatus.agentReadsOpenSession', { id: sessionId })"
              @click="openSession(sessionId)"
            >
              {{ t("systemStatus.agentReadsSessionId", { id: sessionId.slice(0, 8) }) }}
            </button>
            <span v-if="read.knowledgeIds.length > 0">{{
              t("systemStatus.agentReadsKnowledgeCount", { count: read.knowledgeIds.length })
            }}</span>
            <span v-if="read.omittedSessionCount + read.omittedKnowledgeCount > 0">{{
              t("systemStatus.agentReadsOmitted", { count: read.omittedSessionCount + read.omittedKnowledgeCount })
            }}</span>
          </div>
        </UiBoxRow>
      </div>

      <GrowingListFoot v-if="reads.length > 0" name="agent-reads" :list="foot" undated @more="loadMore" />
    </div>

    <p class="manage-section manage-note">{{ t("systemStatus.agentReadsHint") }}</p>
  </section>
</template>

<style scoped>
.agent-reads__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-4);
}

.agent-reads__stats-scroll {
  max-height: 240px;
  overflow: auto;
  overscroll-behavior: contain;
}

.agent-reads__stats-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}

.agent-reads__stats-table th,
.agent-reads__stats-table td {
  padding: var(--space-1) var(--space-2) var(--space-1) 0;
  border-bottom: 1px solid var(--border-muted);
  text-align: left;
  white-space: nowrap;
}

.agent-reads__stats-table thead th {
  color: var(--fg-muted);
  font-weight: 600;
}

.agent-reads__stats-table tbody tr:hover {
  background: color-mix(in srgb, var(--bg-muted) 55%, var(--bg-surface));
}

.agent-reads__stats-table tbody th {
  font-weight: 400;
}

.agent-reads__stats-table .is-numeric {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.agent-reads__stats-table .is-danger {
  color: var(--danger);
}

.agent-reads__list {
  max-height: 420px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.agent-reads__list :deep(.ui-box-row) {
  padding-inline: 0;
  border-top: 0;
}

.agent-reads__list :deep(.ui-box-row:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.agent-reads__time {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.agent-reads__facts {
  display: flex;
  flex-wrap: wrap;
  margin-top: 2px;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.agent-reads__facts > span + span::before {
  padding-inline: var(--space-1);
  content: "·";
}

.agent-reads__ids {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.agent-reads__id {
  padding: 0 var(--space-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--accent);
  font: inherit;
  cursor: pointer;
}

.agent-reads__id:hover {
  background: var(--accent-soft);
}

.agent-reads__id:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
</style>
