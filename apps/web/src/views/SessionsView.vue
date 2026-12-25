<script setup lang="ts">
import { computed, onBeforeUnmount, useTemplateRef, watch } from "vue";
import { useRoute } from "vue-router";
import { ListChecks, PanelRight, Search } from "lucide-vue-next";
import { storeToRefs } from "pinia";
import type { OutstandingItemStatus, WorkSessionRecord } from "@work-intelligence/core";
import PageHeader from "../components/layout/PageHeader.vue";
import PageToolbar from "../components/layout/PageToolbar.vue";
import OutstandingItemsBox from "../components/domain/OutstandingItemsBox.vue";
import ProjectFilterMenu from "../components/domain/ProjectFilterMenu.vue";
import SessionRow from "../components/domain/SessionRow.vue";
import UiActionMenu from "../components/ui/UiActionMenu.vue";
import type { FilterChip } from "../components/ui/types";
import UiBox from "../components/ui/UiBox.vue";
import UiBoxTitle from "../components/ui/UiBoxTitle.vue";
import UiButton from "../components/ui/UiButton.vue";
import UiDateRangeMenu from "../components/ui/UiDateRangeMenu.vue";
import UiEmptyState from "../components/ui/UiEmptyState.vue";
import UiFilterChips from "../components/ui/UiFilterChips.vue";
import UiFlash from "../components/ui/UiFlash.vue";
import UiGroupLabel from "../components/ui/UiGroupLabel.vue";
import UiPagination from "../components/ui/UiPagination.vue";
import UiSkeleton from "../components/ui/UiSkeleton.vue";
import UiTextInput from "../components/ui/UiTextInput.vue";
import UiUnderlineNav from "../components/ui/UiUnderlineNav.vue";
import VirtualList from "../components/VirtualList.vue";
import { useMediaQuery } from "../composables/useMediaQuery";
import { useProjectChip } from "../composables/useProjectChip";
import { useReaderDock } from "../composables/useReaderDock";
import { useListReload } from "../composables/useListReload";
import { enumQuery, pageQuery, stringQuery, useRouteQuery } from "../composables/useRouteQuery";
import { router } from "../router";
import { useOutstandingItemsStore, type OutstandingClosedFilter } from "../stores/outstanding-items";
import { useProjectsStore } from "../stores/projects";
import { useSessionDayInsightsStore } from "../stores/session-day-insights";
import { useSessionsStore } from "../stores/sessions";
import { useTodayStore } from "../stores/today";
import { formatDateRangeText, formatDayGroup, localDate } from "../utils/format";
import {
  listPageSizeOptions,
  outstandingItemStatusLabels,
  voidedFilterOptions,
  type ListPageSize,
} from "../utils/labels";
import { localDayOf, sessionDayRange, type SessionDaySummary } from "../utils/session-day-insights";
import { filterChip } from "../utils/filter-chips";
import { t } from "../i18n";

type SessionsTab = "sessions" | "outstanding";
const sessionTabs: readonly SessionsTab[] = ["sessions", "outstanding"];

const route = useRoute();
const narrow = useMediaQuery("(max-width: 639px)");
const wide = useMediaQuery("(min-width: 768px)");
const dock = useReaderDock();
const sessionsStore = useSessionsStore();
const { today } = storeToRefs(useTodayStore());
const {
  sessions,
  sessionsCreatedKnowledge,
  sessionsLoading,
  sessionsLoaded,
  sessionsAppliedScope,
  sessionsError,
  sessionsSkippedRecords,
  searchTerm,
  selectedProjectId,
  selectedAgent,
  agentOptions,
  sessionPage,
  sessionPageSize,
  sessionPageInfo,
  dateFrom,
  dateTo,
  voidedFilter,
  sessionFilterError,
  hasSessionFilters,
  selectedDetail,
} = storeToRefs(sessionsStore);
const { loadSessions, retrySessions, clearSessionFilters, setSessionsListActive } = sessionsStore;
const { openSessionDetail, openListedSession } = sessionsStore;
const { dashboard } = storeToRefs(useProjectsStore());
const dayInsightsStore = useSessionDayInsightsStore();
const { insights: dayInsights } = storeToRefs(dayInsightsStore);
const outstandingItemsStore = useOutstandingItemsStore();
const {
  items: outstandingItems,
  projectId: outstandingProjectId,
  status: outstandingStatus,
  page: outstandingPage,
  pageSize: outstandingPageSize,
  from: outstandingFrom,
  to: outstandingTo,
  closedFilter: outstandingClosedFilter,
  pageInfo: outstandingPageInfo,
  pendingTotal: pendingOutstandingTotal,
  loading: outstandingLoading,
  loaded: outstandingLoaded,
  error: outstandingError,
} = storeToRefs(outstandingItemsStore);
const { reload: reloadOutstandingItems, setListActive: setOutstandingItemsListActive } = outstandingItemsStore;

useRouteQuery("q", searchTerm, stringQuery());
useRouteQuery("project", selectedProjectId, stringQuery());
useRouteQuery("agent", selectedAgent, stringQuery());
useRouteQuery("from", dateFrom, stringQuery());
useRouteQuery("to", dateTo, stringQuery());
useRouteQuery(
  "voided",
  voidedFilter,
  enumQuery(
    voidedFilterOptions.map((option) => option.value),
    "exclude",
  ),
);
useRouteQuery("page", sessionPage, pageQuery());
useRouteQuery(
  "size",
  sessionPageSize,
  enumQuery(
    listPageSizeOptions.map((option) => option.value),
    20,
  ),
);
useRouteQuery("itemProject", outstandingProjectId, stringQuery());
useRouteQuery("itemFrom", outstandingFrom, stringQuery());
useRouteQuery("itemTo", outstandingTo, stringQuery());
useRouteQuery(
  "itemStatus",
  outstandingStatus,
  enumQuery<OutstandingItemStatus>(Object.keys(outstandingItemStatusLabels) as OutstandingItemStatus[], "pending"),
);
useRouteQuery(
  "itemClosed",
  outstandingClosedFilter,
  enumQuery<OutstandingClosedFilter>(["all", "hide_source_session"], "all"),
);
useRouteQuery("itemPage", outstandingPage, pageQuery());
useRouteQuery(
  "itemSize",
  outstandingPageSize,
  enumQuery<ListPageSize>(
    listPageSizeOptions.map((option) => option.value),
    10,
  ),
);

const { reloadNow } = useListReload({
  load: loadSessions,
  page: sessionPage,
  filters: [selectedProjectId, selectedAgent, dateFrom, dateTo, voidedFilter, sessionPageSize],
  search: searchTerm,
});

useListReload({
  load: () => outstandingItemsStore.listEnabled && reloadOutstandingItems(),
  page: outstandingPage,
  filters: [
    outstandingProjectId,
    outstandingStatus,
    outstandingPageSize,
    outstandingFrom,
    outstandingTo,
    outstandingClosedFilter,
  ],
});
const projectChip = useProjectChip(selectedProjectId);

const reader = useTemplateRef<HTMLElement>("reader");

const tab = computed<SessionsTab>({
  get: () => {
    const value = String(route.params.tab ?? "");
    return (sessionTabs as readonly string[]).includes(value) ? (value as SessionsTab) : "sessions";
  },
  set: (value) =>
    void router.replace({
      name: "sessions",
      params: { tab: value === "sessions" ? undefined : value },
      query: route.query,
    }),
});
const agentItems = computed(() => [
  { value: "", label: t("common.allAgents") },
  ...agentOptions.value.map((agent) => ({ value: agent, label: agent })),
]);
const dateRange = computed({
  get: () => ({ from: dateFrom.value, to: dateTo.value }),
  set: (range) => {
    dateFrom.value = range.from;
    dateTo.value = range.to;
  },
});
const sessionFilterChips = computed(() => {
  const chips: FilterChip[] = [];
  const applied = sessionsAppliedScope.value?.q;
  if (applied) chips.push(filterChip("q", t("ui.searchFilter"), applied));
  if (projectChip.value) chips.push(projectChip.value);
  if (selectedAgent.value) chips.push(filterChip("agent", t("common.agent"), selectedAgent.value));
  if (dateFrom.value || dateTo.value) {
    chips.push(filterChip("date", t("ui.date"), formatDateRangeText(dateRange.value)));
  }
  if (voidedFilter.value !== "exclude") {
    const voided = voidedFilterOptions.find((option) => option.value === voidedFilter.value);
    chips.push(filterChip("voided", t("common.void"), voided?.label ?? voidedFilter.value));
  }
  return chips;
});
const sessionTabCount = computed(() => {
  if (!sessionsLoaded.value) return undefined;
  const total = sessionPageInfo.value.total;
  const narrowed = Boolean(
    sessionsAppliedScope.value?.q || selectedProjectId.value || selectedAgent.value || dateFrom.value || dateTo.value,
  );
  const all = dashboard.value.finalizedSessions;
  return narrowed && voidedFilter.value === "exclude" && all > total
    ? t("common.filteredCount", { shown: total, total: all })
    : total;
});

const tabs = computed(() => [
  {
    value: "sessions" as const,
    label: t("common.workHistory"),
    icon: ListChecks,
    count: sessionTabCount.value,
  },
  {
    value: "outstanding" as const,
    label: t("common.openItems"),
    icon: ListChecks,
    count: pendingOutstandingTotal.value,
  },
]);

function removeSessionFilter(key: string): void {
  if (key === "q") searchTerm.value = "";
  else if (key === "project") selectedProjectId.value = "";
  else if (key === "agent") selectedAgent.value = "";
  else if (key === "date") dateRange.value = { from: "", to: "" };
  else voidedFilter.value = "exclude";
}

function dayGroupAt(index: number): string | undefined {
  const current = sessions.value[index];
  if (!current) {
    return undefined;
  }
  const now = localDate(today.value);
  const label = formatDayGroup(current.completedAt, now);
  const previous = sessions.value[index - 1];
  return !previous || formatDayGroup(previous.completedAt, now) !== label ? label : undefined;
}

function daySummaryOf(session: WorkSessionRecord): string | undefined {
  const summary: SessionDaySummary | undefined = dayInsights.value?.days.get(localDayOf(session.completedAt));
  if (!summary) {
    return undefined;
  }
  if (summary.failed > 0) {
    return t("sessions.daySummaryFailed", { total: summary.total, failed: summary.failed });
  }
  if (summary.passed === summary.total && summary.partial === 0) {
    return t("sessions.daySummaryAllPassed", { total: summary.total });
  }
  const fullyPassed = summary.passed - summary.partial;
  return fullyPassed > 0
    ? t("sessions.daySummaryPassed", { total: summary.total, passed: fullyPassed })
    : t("sessions.daySummaryTotal", { total: summary.total });
}

function openSession(session: WorkSessionRecord): void {
  void openListedSession(session.id);
}

watch(
  tab,
  (selectedTab) => {
    setSessionsListActive(selectedTab === "sessions");
    setOutstandingItemsListActive(selectedTab === "outstanding");
  },
  { immediate: true },
);
// Whole-day numbers come from the timeline, which cannot filter by Agent or text or include voided Sessions, so under those filters they are left out.
// The decision uses the filters the list was actually requested with, and waits while the list still shows the previous answer.
watch(
  [sessions, tab, sessionsAppliedScope],
  () => {
    const applied = sessionsAppliedScope.value;
    const comparable =
      tab.value === "sessions" && applied && !applied.agent && !applied.q && applied.voided === "exclude";
    const range = comparable ? sessionDayRange(sessions.value.map((item) => item.completedAt)) : null;
    dayInsightsStore.scope = range && applied ? { ...range, projectId: applied.projectId } : null;
  },
  { immediate: true },
);

watch(reader, (element) => (dock.value = element), { flush: "post" });

onBeforeUnmount(() => {
  dock.value = null;
  dayInsightsStore.scope = null;
  setSessionsListActive(false);
  setOutstandingItemsListActive(false);
});
</script>

<template>
  <div :class="{ workbench: wide }">
    <div class="workbench__list">
      <PageHeader :description="t('sessions.everyFinishedTaskLeavesTraceable')" />

      <PageToolbar>
        <UiUnderlineNav v-model="tab" :items="tabs" :label="t('sessions.workHistoryTabs')" id-prefix="sessions" />
        <form v-if="tab === 'sessions'" class="sessions-search" role="search" @submit.prevent="reloadNow">
          <UiTextInput
            v-model="searchTerm"
            class="sessions-search__input"
            type="search"
            :icon="Search"
            :label="t('sessions.searchWorkHistory')"
            :placeholder="t('common.searchTitleSummaryOrEvent')"
          />
        </form>
      </PageToolbar>

      <UiFlash v-if="sessionFilterError && tab === 'sessions'" tone="danger">{{ sessionFilterError }}</UiFlash>
      <UiFlash v-else-if="sessionsError && tab === 'sessions'" tone="danger" data-testid="sessions-error">
        {{ sessionsError }}
        <template #actions
          ><UiButton size="sm" @click="retrySessions">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <UiFlash
        v-else-if="sessionsSkippedRecords > 0 && tab === 'sessions'"
        tone="attention"
        data-testid="sessions-search-incomplete"
      >
        {{ t("common.searchSkippedRecords", { count: sessionsSkippedRecords }) }}
      </UiFlash>

      <section
        v-if="tab === 'sessions'"
        id="sessions-panel-sessions"
        role="tabpanel"
        aria-labelledby="sessions-tab-sessions"
      >
        <UiBox sticky-header>
          <template #header>
            <UiBoxTitle :icon="ListChecks" :title="sessionsLoaded ? `${sessionPageInfo.total} Sessions` : 'Sessions'">
              <span v-if="sessionPageInfo.total" class="sessions__range">{{
                t("sessions.showing", { from: sessionPageInfo.from, to: sessionPageInfo.to })
              }}</span>
            </UiBoxTitle>
            <div class="sessions__filters">
              <ProjectFilterMenu
                v-model="selectedProjectId"
                :header="t('common.filterProject')"
                align="end"
                scope="all"
              />
              <UiActionMenu
                v-if="agentOptions.length > 0"
                v-model="selectedAgent"
                :label="t('common.agent')"
                :header="t('common.filterAgent')"
                default-value=""
                align="end"
                :items="agentItems"
              />
              <UiDateRangeMenu v-model="dateRange" />
              <UiActionMenu
                v-model="voidedFilter"
                :label="t('common.void')"
                :header="t('sessions.voidedSessions')"
                default-value="exclude"
                align="end"
                :items="voidedFilterOptions"
              />
            </div>
          </template>

          <UiFilterChips
            :chips="sessionFilterChips"
            clearable
            @remove="removeSessionFilter"
            @clear="clearSessionFilters"
          />
          <UiSkeleton v-if="sessionsLoading && !sessionsLoaded" :count="5" :label="t('sessions.loadingWorkHistory')" />
          <UiEmptyState
            v-else-if="sessionsLoaded && sessions.length === 0"
            :icon="ListChecks"
            :title="hasSessionFilters ? t('sessions.noSessionsMatchTheFilters') : t('common.noWorkRecordsYet')"
            :description="
              hasSessionFilters
                ? t('common.adjustTheSearchOrFilters')
                : t('sessions.sessionsCompletedInTrackedProjects')
            "
          >
            <template v-if="hasSessionFilters" #action
              ><UiButton @click="clearSessionFilters">{{ t("common.clearFilters") }}</UiButton></template
            >
          </UiEmptyState>
          <VirtualList
            v-else-if="sessions.length > 0"
            :items="sessions"
            :item-key="(item) => item.id"
            :enabled="!narrow"
            :fit-viewport="!narrow"
            :fit-viewport-to-panel="!narrow"
            :fill-available-space="!narrow"
            :label="t('sessions.workHistoryList')"
          >
            <template #default="{ item, index }">
              <UiGroupLabel v-if="dayGroupAt(index)" :summary="daySummaryOf(item)">{{
                dayGroupAt(index)
              }}</UiGroupLabel>
              <SessionRow
                :session="item"
                timeline
                :selected="selectedDetail?.session.id === item.id"
                :highlight="sessionsAppliedScope?.q"
                :created-knowledge="sessionsCreatedKnowledge[item.id]"
                @open="openSession"
              />
            </template>
          </VirtualList>

          <template v-if="sessionsLoaded && sessionPageInfo.total > 0" #footer>
            <UiPagination
              v-model:page-size="sessionPageSize"
              :page-info="sessionPageInfo"
              :size-label="t('sessions.workHistoryPerPage')"
              @page="sessionPage = $event"
            />
          </template>
        </UiBox>
      </section>
      <section v-else id="sessions-panel-outstanding" role="tabpanel" aria-labelledby="sessions-tab-outstanding">
        <OutstandingItemsBox
          v-model:project-id="outstandingProjectId"
          v-model:status="outstandingStatus"
          v-model:page="outstandingPage"
          v-model:page-size="outstandingPageSize"
          v-model:from="outstandingFrom"
          v-model:to="outstandingTo"
          v-model:closed-filter="outstandingClosedFilter"
          :items="outstandingItems"
          :page-info="outstandingPageInfo"
          :loading="outstandingLoading"
          :loaded="outstandingLoaded"
          :error="outstandingError"
          @retry="reloadOutstandingItems"
          @open-session="openSessionDetail"
          @show-sessions="tab = 'sessions'"
        />
      </section>
    </div>
    <div v-if="wide" ref="reader" class="workbench__reader">
      <UiEmptyState
        v-if="!selectedDetail"
        :icon="PanelRight"
        :title="t('sessions.chooseASession')"
        :description="t('sessions.chooseASessionHint')"
      />
    </div>
  </div>
</template>

<style scoped>
.workbench {
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  grid-template-columns: clamp(320px, 28vw, 400px) minmax(0, 1fr);
  height: 100%;
}

.workbench > .workbench__list {
  container: list / inline-size;
  padding: var(--space-4) var(--space-4) 0;
  overflow-y: auto;
}

.workbench__reader {
  min-width: 0;
  background: var(--bg-surface);
}

@media (min-width: 1600px) {
  .workbench {
    grid-template-columns: clamp(400px, 24vw, 520px) minmax(0, 1fr);
  }
}

.sessions-search {
  display: flex;
  flex: 1;
  gap: var(--space-2);
}

.sessions-search__input {
  flex: 1;
}

.sessions__range {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.sessions__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}
</style>
