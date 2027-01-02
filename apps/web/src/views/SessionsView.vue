<script setup lang="ts">
import UiSelect from "../components/ui/UiSelect.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { useRoute } from "vue-router";
import { PhMagnifyingGlass, PhClockCounterClockwise, PhSlidersHorizontal } from "@phosphor-icons/vue";
import { storeToRefs } from "pinia";
import {
  SESSION_VERIFICATION_FILTERS,
  type OutstandingItemStatus,
  type WorkSessionRecord,
} from "@work-intelligence/core";
import PageHeader from "../components/layout/PageHeader.vue";
import Workbench from "../components/layout/Workbench.vue";
import GrowingListFoot from "../components/domain/GrowingListFoot.vue";
import OutstandingItemsBox from "../components/domain/OutstandingItemsBox.vue";
import ProjectFilterSelect from "../components/domain/ProjectFilterSelect.vue";
import TodayWeek from "../components/domain/TodayWeek.vue";
import UserDecisionsBox from "../components/domain/UserDecisionsBox.vue";
import SessionRow from "../components/domain/SessionRow.vue";
import type { FilterChip } from "../components/ui/types";
import UiButton from "../components/ui/UiButton.vue";
import UiDateRangeMenu from "../components/ui/UiDateRangeMenu.vue";
import UiEmptyState from "../components/ui/UiEmptyState.vue";
import UiFilterChips from "../components/ui/UiFilterChips.vue";
import UiFlash from "../components/ui/UiFlash.vue";
import UiGroupLabel from "../components/ui/UiGroupLabel.vue";
import UiIconButton from "../components/ui/UiIconButton.vue";
import UiSkeleton from "../components/ui/UiSkeleton.vue";
import UiTextInput from "../components/ui/UiTextInput.vue";
import UiSegmentedControl from "../components/ui/UiSegmentedControl.vue";
import VirtualList from "../components/VirtualList.vue";
import { watchKeyHints } from "../composables/useShellKeys";
import { useMediaQuery } from "../composables/useMediaQuery";
import { openBesideList, watchListPreview } from "../composables/list-preview";
import { useProjectChip } from "../composables/useProjectChip";
import { useListReload } from "../composables/useListReload";
import { useFirstNewRow } from "../composables/useFirstNewRow";
import { rowsQuery } from "../composables/useGrowingList";
import { dateQuery, enumQuery, stringQuery, useRouteQuery } from "../composables/useRouteQuery";
import { router } from "../router";
import { useActivityStore } from "../stores/activity";
import { useOutstandingItemsStore, type OutstandingClosedFilter } from "../stores/outstanding-items";
import { useSessionDayInsightsStore } from "../stores/session-day-insights";
import { OPEN_NEXT_STEP, useSessionsStore, type SessionResultFilter } from "../stores/sessions";
import { useTodayStore } from "../stores/today";
import { formatDateRangeText, formatDayGroup, localDate } from "../utils/format";
import { outstandingItemStatusLabels, voidedFilterOptions } from "../utils/labels";
import { localDayOf, sessionDayRange, type SessionDaySummary } from "../utils/session-day-insights";
import { listTotalText } from "../utils/list-position";
import { filterChip } from "../utils/filter-chips";
import { verificationStatus, sessionVerificationVisual } from "../utils/status";
import { agentClientName } from "../utils/agent-reads";
import { nothingListed } from "../utils/nothing-listed";
import { t } from "../i18n";

type SessionsTab = "sessions" | "outstanding";
/** What the open items tab lists: what is left to do, or what the user decided. */
type OutstandingSubject = "items" | "decisions";
const sessionTabs: readonly SessionsTab[] = ["sessions", "outstanding"];

const route = useRoute();
const narrow = useMediaQuery("(max-width: 639px)");
const sessionsStore = useSessionsStore();
const { today } = storeToRefs(useTodayStore());
const activityStore = useActivityStore();
const { listedDays, activityLoaded, activityError } = storeToRefs(activityStore);
const {
  sessions,
  sessionsLoading,
  sessionsSettled,
  sessionsListId,
  sessionsAppliedScope,
  sessionsError,
  sessionsUnreadable,
  searchTerm,
  selectedProjectId,
  selectedAgent,
  agentOptions,
  sessionRows,
  sessionsFoot,
  closedFromList,
  dateFrom,
  dateTo,
  voidedFilter,
  verificationFilter,
  selectedDetail,
  refusal,
  sessionFilterError,
  hasSessionFilters,
} = storeToRefs(sessionsStore);
const { loadSessions, loadMoreSessions, retrySessions, clearSessionFilters, setSessionsListActive } = sessionsStore;
const { openSessionDetail } = sessionsStore;
const dayInsightsStore = useSessionDayInsightsStore();
const { insights: dayInsights } = storeToRefs(dayInsightsStore);
const outstandingItemsStore = useOutstandingItemsStore();
const {
  items: outstandingItems,
  projectId: outstandingProjectId,
  status: outstandingStatus,
  rows: outstandingRows,
  from: outstandingFrom,
  to: outstandingTo,
  closedFilter: outstandingClosedFilter,
  searchTerm: outstandingSearch,
  appliedSearchTerm: outstandingSearched,
  listId: outstandingListId,
  foot: outstandingFoot,
  pendingTotal: pendingOutstandingTotal,
  loading: outstandingLoading,
  loaded: outstandingLoaded,
  settled: outstandingSettled,
  error: outstandingError,
} = storeToRefs(outstandingItemsStore);
const {
  reload: reloadOutstandingItems,
  loadMore: loadMoreOutstandingItems,
  setListActive: setOutstandingItemsListActive,
  setPendingTotalActive: setPendingOutstandingTotalActive,
  applySearch: applyOutstandingSearch,
} = outstandingItemsStore;

useRouteQuery("q", searchTerm, stringQuery());
useRouteQuery("project", selectedProjectId, stringQuery());
useRouteQuery("agent", selectedAgent, stringQuery());
useRouteQuery("from", dateFrom, dateQuery());
useRouteQuery("to", dateTo, dateQuery());
useRouteQuery(
  "voided",
  voidedFilter,
  enumQuery(
    voidedFilterOptions.map((option) => option.value),
    "exclude",
  ),
);
useRouteQuery(
  "verification",
  verificationFilter,
  enumQuery<SessionResultFilter | "">(["", ...SESSION_VERIFICATION_FILTERS, OPEN_NEXT_STEP], ""),
);
useRouteQuery("rows", sessionRows, rowsQuery());
useRouteQuery("itemProject", outstandingProjectId, stringQuery());
useRouteQuery("itemFrom", outstandingFrom, dateQuery());
useRouteQuery("itemTo", outstandingTo, dateQuery());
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
useRouteQuery("itemQ", outstandingSearch, stringQuery());
useRouteQuery("itemRows", outstandingRows, rowsQuery());

const { reloadNow: searchOutstandingNow } = useListReload({
  load: applyOutstandingSearch,
  rows: outstandingRows,
  filters: [outstandingProjectId, outstandingStatus, outstandingFrom, outstandingTo, outstandingClosedFilter],
  search: outstandingSearch,
});
const { reloadNow } = useListReload({
  load: loadSessions,
  rows: sessionRows,
  filters: [selectedProjectId, selectedAgent, dateFrom, dateTo, voidedFilter, verificationFilter],
  search: searchTerm,
});

const projectChip = useProjectChip(selectedProjectId);
const newRows = useFirstNewRow(() => sessions.value.map((item) => item.id), focusSession);

// Which list the open items tab shows; each keeps its own filters while the other is there.
const subject = ref<OutstandingSubject>("items");

useRouteQuery("show", subject, enumQuery<OutstandingSubject>(["items", "decisions"], "items"));

const listTop = useTemplateRef<HTMLElement>("listTop");
const subjectPicker = useTemplateRef<{ $el: HTMLElement }>("subjectPicker");
const sessionList = useTemplateRef<{ focusItem: (index: number) => Promise<void> }>("sessionList");
// Date and void filters sit behind "more"; a link that sets one opens it.
const moreFilters = ref(false);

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
  ...agentOptions.value.map((agent) => ({ value: agent, label: agentClientName(agent) })),
]);
// `partial` is passed with stated gaps, the same judgement the rows show.
const verificationItems = computed(() => [
  { value: "" as const, label: t("sessions.allResults") },
  ...SESSION_VERIFICATION_FILTERS.map((value) => ({
    value,
    label:
      value === "partial"
        ? sessionVerificationVisual({ verification: { status: "passed", gaps: [value] } }).label
        : verificationStatus[value].label,
  })),
  { value: OPEN_NEXT_STEP, label: t("sessions.openNextStep") },
]);
const moreShown = computed(
  () =>
    moreFilters.value ||
    Boolean(searchTerm.value || dateFrom.value || dateTo.value) ||
    voidedFilter.value !== "exclude",
);
const leftOutNotes = computed(() => {
  const { verification = 0, searchedText = 0 } = sessionsUnreadable.value ?? {};
  return [
    ...(verification > 0 ? [t("unreadable.sessionsLeftOut", { count: verification })] : []),
    ...(searchedText > 0 ? [t("unreadable.sessionsNotSearched", { count: searchedText })] : []),
  ];
});
const selectedDay = computed(() => (dateFrom.value && dateFrom.value === dateTo.value ? dateFrom.value : ""));
/** The week's numbers follow the project alone. */
const listFilteredFurther = computed(() =>
  Boolean(searchTerm.value || selectedAgent.value || verificationFilter.value || voidedFilter.value !== "exclude"),
);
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
  if (verificationFilter.value) {
    const result = verificationItems.value.find((item) => item.value === verificationFilter.value);
    chips.push(filterChip("verification", t("sessions.result"), result?.label ?? verificationFilter.value));
  }
  if (selectedAgent.value) chips.push(filterChip("agent", t("common.agent"), agentClientName(selectedAgent.value)));
  if (dateFrom.value || dateTo.value) {
    chips.push(filterChip("date", t("ui.date"), formatDateRangeText(dateRange.value)));
  }
  if (voidedFilter.value !== "exclude") {
    const voided = voidedFilterOptions.find((option) => option.value === voidedFilter.value);
    chips.push(filterChip("voided", t("common.void"), voided?.label ?? voidedFilter.value));
  }
  return chips;
});
const tabs = computed(() => [
  {
    value: "sessions" as const,
    label: t("sessions.work"),
  },
  {
    value: "outstanding" as const,
    label: t("common.openItems"),
    count: pendingOutstandingTotal.value,
  },
]);
const tabSwitch = computed(() => ({
  options: tabs.value,
  label: t("sessions.workHistoryTabs"),
  idPrefix: "sessions",
}));
const subjectSwitch = computed(() => ({
  options: [
    { value: "items" as const, label: t("common.openItems") },
    { value: "decisions" as const, label: t("followUp.subject") },
  ],
  label: t("followUp.show"),
  defaultValue: "items" as const,
  size: "sm" as const,
}));

function removeSessionFilter(key: string): void {
  if (key === "q") searchTerm.value = "";
  else if (key === "project") selectedProjectId.value = "";
  else if (key === "agent") selectedAgent.value = "";
  else if (key === "verification") verificationFilter.value = "";
  else if (key === "date") dateRange.value = { from: "", to: "" };
  else voidedFilter.value = "exclude";
}

/** Brings a row of the list into view, wherever in it the row is, and hands it the keyboard. */
function focusSession(id: string): void {
  if (narrow.value) return document.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(id)}"] button`)?.focus();
  void sessionList.value?.focusItem(sessions.value.findIndex((item) => item.id === id));
}

function loadMore(): void {
  newRows.expect();
  void loadMoreSessions();
}

function selectDay(date: string): void {
  dateRange.value = { from: date, to: date };
}

function openSession(session: WorkSessionRecord): void {
  void openBesideList(session.id);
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
    const passed = summary.passed - summary.partial;
    return t("sessions.daySummaryFailed", { total: summary.total, passed, failed: summary.failed });
  }
  if (summary.passed === summary.total && summary.partial === 0) {
    return t("sessions.daySummaryAllPassed", { total: summary.total });
  }
  const fullyPassed = summary.passed - summary.partial;
  return fullyPassed > 0
    ? t("sessions.daySummaryPassed", { total: summary.total, passed: fullyPassed })
    : t("sessions.daySummaryTotal", { total: summary.total });
}

watch(
  [tab, subject],
  ([selectedTab, shown]) => {
    setSessionsListActive(selectedTab === "sessions");
    setOutstandingItemsListActive(selectedTab === "outstanding" && shown === "items");
  },
  { immediate: true },
);
// The two lists are two pages, each with this menu: the keyboard stays on it as one takes the other's place.
watch(subject, async () => {
  await nextTick();
  if (!document.activeElement || document.activeElement === document.body)
    subjectPicker.value?.$el.querySelector("select")?.focus();
});
// Whole-day numbers come from the timeline, which cannot filter by Agent or text or include voided Sessions, so under those filters they are left out.
// The decision uses the filters the list was actually requested with, and waits while the list still shows the previous answer.
watch(
  [sessions, tab, sessionsAppliedScope],
  () => {
    const applied = sessionsAppliedScope.value;
    const comparable =
      tab.value === "sessions" &&
      applied &&
      !applied.agent &&
      !applied.q &&
      !applied.verification &&
      applied.voided === "exclude";
    const range = comparable ? sessionDayRange(sessions.value.map((item) => item.completedAt)) : null;
    dayInsightsStore.scope = range && applied ? { ...range, projectId: applied.projectId } : null;
  },
  { immediate: true },
);

// On a narrow screen the column scrolls, not the list: another list starts at its top there too.
watch(sessionsListId, () => listTop.value?.parentElement?.scrollTo?.({ top: 0 }));
// The record that was closed may stand past the rows drawn, or past the ones read until now.
watch(
  [closedFromList, sessions],
  () => {
    const id = closedFromList.value;
    if (!id || !sessions.value.some((item) => item.id === id)) return;
    closedFromList.value = "";
    const active = document.activeElement;
    if (!active || active === document.body || active.closest("[data-session-id]")) focusSession(id);
  },
  { flush: "post" },
);
watchKeyHints(() => (tab.value === "sessions" && sessions.value.length > 0 ? ["read"] : []));
watchListPreview({
  active: () => tab.value === "sessions",
  listKey: () => (sessionsAppliedScope.value ? sessionsListId.value : null),
  firstId: () => sessions.value[0]?.id,
});

watch(selectedProjectId, (project) => activityStore.setActive(true, project));

onMounted(() => {
  activityStore.setActive(true, selectedProjectId.value);
  setPendingOutstandingTotalActive(true);
});
onBeforeUnmount(() => {
  activityStore.setActive(false);
  dayInsightsStore.scope = null;
  setSessionsListActive(false);
  setOutstandingItemsListActive(false);
  setPendingOutstandingTotalActive(false);
});
</script>

<template>
  <Workbench v-if="tab === 'sessions'">
    <template #head>
      <PageHeader one-line>
        <!-- The line is there from the start, so the count does not push the page down as it arrives. -->
        <template #description>{{
          sessionsAppliedScope && !sessionsError ? listTotalText(sessionsFoot, sessionsAppliedScope.q) : "\u00a0"
        }}</template>
        <template #actions><ProjectFilterSelect v-model="selectedProjectId" scope="all" /></template>
      </PageHeader>
      <PageToolbar>
        <UiSegmentedControl v-model="tab" class="page-toolbar__tabs" v-bind="tabSwitch" />
      </PageToolbar>
      <TodayWeek
        :days="listedDays"
        :today="today"
        :known="activityLoaded && !activityError"
        :unfiltered="listFilteredFurther"
        :selected="selectedDay"
        @select="selectDay"
      />
      <div class="sessions__filters">
        <UiSelect
          v-model="verificationFilter"
          :label="t('sessions.result')"
          default-value=""
          :options="verificationItems"
        />
        <UiSelect v-model="selectedAgent" :label="t('common.agent')" default-value="" :options="agentItems" />
        <UiIconButton
          :icon="PhSlidersHorizontal"
          :label="t('sessions.moreFilters')"
          :aria-expanded="moreShown"
          @click="moreFilters = !moreShown"
        />
        <template v-if="moreShown">
          <form class="sessions-search" role="search" @submit.prevent="reloadNow">
            <UiTextInput
              v-model="searchTerm"
              class="sessions-search__input"
              type="search"
              :icon="PhMagnifyingGlass"
              :label="t('sessions.searchWorkHistory')"
              :placeholder="t('common.searchTitleSummaryOrEvent')"
            />
          </form>
          <UiDateRangeMenu v-model="dateRange" />
          <UiSelect
            v-model="voidedFilter"
            :label="t('common.void')"
            default-value="exclude"
            :options="voidedFilterOptions"
          />
        </template>
      </div>
      <UiFilterChips :chips="sessionFilterChips" clearable @remove="removeSessionFilter" @clear="clearSessionFilters" />
      <UiFlash v-if="sessionFilterError" tone="danger">{{ sessionFilterError }}</UiFlash>
      <UiFlash v-else-if="sessionsError" tone="danger" data-testid="sessions-error">
        {{ sessionsError }}
        <template #actions
          ><UiButton size="sm" @click="retrySessions">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <UiFlash v-else-if="leftOutNotes.length > 0" tone="attention" data-testid="sessions-unreadable">
        <p v-for="note in leftOutNotes" :key="note">{{ note }}</p>
      </UiFlash>
    </template>

    <section id="sessions-panel-sessions" ref="listTop" role="tabpanel" aria-labelledby="sessions-tab-sessions">
      <UiSkeleton
        v-if="sessionsLoading && sessions.length === 0 && !sessionsSettled"
        :count="5"
        :label="t('sessions.loadingWorkHistory')"
      />
      <UiEmptyState
        v-else-if="
          nothingListed({
            rows: sessions.length,
            read: sessionsSettled,
            error: sessionFilterError || sessionsError,
          })
        "
        :icon="PhClockCounterClockwise"
        :title="hasSessionFilters ? t('sessions.noSessionsMatchTheFilters') : t('common.noWorkRecordsYet')"
        :description="
          hasSessionFilters ? t('common.adjustTheSearchOrFilters') : t('sessions.sessionsCompletedInTrackedProjects')
        "
      >
        <template v-if="hasSessionFilters" #action
          ><UiButton @click="clearSessionFilters">{{ t("common.clearFilters") }}</UiButton></template
        >
      </UiEmptyState>
      <VirtualList
        v-else-if="sessions.length > 0"
        ref="sessionList"
        :items="sessions"
        :item-key="(item) => item.id"
        :list-id="sessionsListId"
        :enabled="!narrow"
        :estimate-item-height="64"
        max-height="100%"
        :label="t('sessions.workHistoryList')"
      >
        <template #default="{ item, index }">
          <UiGroupLabel v-if="dayGroupAt(index)" :summary="daySummaryOf(item)">{{ dayGroupAt(index) }}</UiGroupLabel>
          <SessionRow
            :session="item"
            timeline
            :selected="selectedDetail?.session.id === item.id"
            :highlight="sessionsAppliedScope?.q"
            @open="openSession"
          />
        </template>
      </VirtualList>
    </section>

    <template v-if="refusal" #reader>
      <UiEmptyState :icon="PhClockCounterClockwise" :title="refusal" />
    </template>

    <template v-if="sessions.length > 0" #foot>
      <GrowingListFoot name="sessions" :list="sessionsFoot" @more="loadMore" />
    </template>
  </Workbench>

  <UserDecisionsBox v-else-if="subject === 'decisions'" @open-session="openSessionDetail">
    <template #tabs>
      <UiSegmentedControl v-model="tab" class="sessions__tabs" v-bind="tabSwitch" />
    </template>
    <template #subject>
      <UiSelect ref="subjectPicker" v-model="subject" v-bind="subjectSwitch" />
    </template>
  </UserDecisionsBox>

  <OutstandingItemsBox
    v-else
    v-model:project-id="outstandingProjectId"
    v-model:status="outstandingStatus"
    v-model:from="outstandingFrom"
    v-model:to="outstandingTo"
    v-model:closed-filter="outstandingClosedFilter"
    v-model:search="outstandingSearch"
    :searched="outstandingSearched"
    :items="outstandingItems"
    :list-id="outstandingListId"
    :foot="outstandingFoot"
    :loading="outstandingLoading"
    :loaded="outstandingLoaded"
    :settled="outstandingSettled"
    :error="outstandingError"
    @retry="reloadOutstandingItems"
    @search-now="searchOutstandingNow"
    @more="loadMoreOutstandingItems"
    @open-session="openSessionDetail"
    @show-sessions="tab = 'sessions'"
  >
    <template #tabs>
      <UiSegmentedControl v-model="tab" class="sessions__tabs" v-bind="tabSwitch" />
    </template>
    <template #subject>
      <UiSelect ref="subjectPicker" v-model="subject" v-bind="subjectSwitch" />
    </template>
  </OutstandingItemsBox>
</template>

<style scoped>
.sessions__tabs {
  margin-bottom: var(--space-6);
}

.sessions-search {
  display: flex;
  flex-basis: 100%;
  gap: var(--space-2);
}

.sessions-search__input {
  flex: 1;
}

.sessions__filters {
  display: flex;
  margin-top: var(--space-3);
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* Result and Agent stand side by side at one width. */
.sessions__filters > .ui-select {
  flex: 1 1 0;
}

section {
  height: 100%;
}

section :deep(.ui-box-row) {
  border-top: 0;
  border-radius: var(--radius);
}

.workbench__head :deep(.ui-filter-chips) {
  padding: var(--space-2) 0 0;
  border-bottom: 0;
}
</style>
