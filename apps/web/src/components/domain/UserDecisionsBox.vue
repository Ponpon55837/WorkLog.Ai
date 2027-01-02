<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhClockCounterClockwise, PhQuestion } from "@phosphor-icons/vue";
import { DECISION_FOLLOW_UP_STATES, type ListedSessionDecision } from "@work-intelligence/core";
import { useFirstNewRow } from "../../composables/useFirstNewRow";
import { rowsQuery } from "../../composables/useGrowingList";
import { useProjectChip } from "../../composables/useProjectChip";
import { dateQuery, enumQuery, stringQuery, useRouteQuery } from "../../composables/useRouteQuery";
import { useSelectedRecord } from "../../composables/useSelectedRecord";
import { useSessionsStore } from "../../stores/sessions";
import { useUserDecisionsStore, type UserDecisionFilter } from "../../stores/user-decisions";
import { decisionStanding } from "../../utils/decision-follow-up";
import { filterChip } from "../../utils/filter-chips";
import { formatCount, formatDateRangeText } from "../../utils/format";
import { listTotalText } from "../../utils/list-position";
import { decisionFollowUpVisual, decisionUnmarkedVisual } from "../../utils/status";
import PageHeader from "../layout/PageHeader.vue";
import Workbench from "../layout/Workbench.vue";
import UiButton from "../ui/UiButton.vue";
import UiDateRangeMenu from "../ui/UiDateRangeMenu.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFilterChips from "../ui/UiFilterChips.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import type { FilterChip } from "../ui/types";
import DatedRow from "./DatedRow.vue";
import GrowingListFoot from "./GrowingListFoot.vue";
import ProjectFilterSelect from "./ProjectFilterSelect.vue";
import UserDecisionReader from "./UserDecisionReader.vue";
import { nothingListed } from "../../utils/nothing-listed";
import { t, type MessageKey } from "../../i18n";

/** What the user decided and what became of it. The states are the server's; nothing here sets one. */
const emit = defineEmits<{ openSession: [sessionId: string] }>();

const FILTERS: readonly UserDecisionFilter[] = [...DECISION_FOLLOW_UP_STATES, "all", "unspecified"];
const EMPTY_TITLES: Record<UserDecisionFilter, MessageKey> = {
  open: "followUp.empty.open",
  unknown: "followUp.empty.unknown",
  done: "followUp.empty.done",
  not_needed: "followUp.empty.notNeeded",
  rule: "followUp.empty.rule",
  all: "followUp.empty.all",
  unspecified: "followUp.empty.unspecified",
};

const store = useUserDecisionsStore();
const { active, state, projectId, from, to, rows, decisions, counts, settled, foot, loading, loaded, error } =
  storeToRefs(store);
const { refusal } = storeToRefs(useSessionsStore());

useRouteQuery("decisionState", state, enumQuery<UserDecisionFilter>(FILTERS, "open"));
useRouteQuery("decisionProject", projectId, stringQuery());
useRouteQuery("decisionFrom", from, dateQuery());
useRouteQuery("decisionTo", to, dateQuery());
useRouteQuery("decisionRows", rows, rowsQuery());

const newRows = useFirstNewRow(() => decisions.value.map(({ id }) => id), focusNewRow);
const projectChip = useProjectChip(projectId);

const chosenId = ref("");
const { list, shownId, index, hasNext, wide, choose, focusRow, step, back } = useSelectedRecord({
  chosenId,
  ids: () => decisions.value.map(({ id }) => id),
  scope: [state, projectId, from, to],
  rowAttribute: "data-decision-id",
  dropMissing: true,
  more: { has: () => foot.value.hasMore, load: store.loadMore },
});

// Where the decision being read stood, so the one that takes its place is read next.
const readingAt = ref(0);

const reading = computed(() => decisions.value.find(({ id }) => id === shownId.value));
const dateRange = computed({
  get: () => ({ from: from.value, to: to.value }),
  set: (range) => {
    from.value = range.from;
    to.value = range.to;
  },
});
const stateOptions = computed(() => FILTERS.map((value) => ({ value, label: countedLabel(value) })));
const filterChips = computed(() => {
  const chips: FilterChip[] = projectChip.value ? [projectChip.value] : [];
  if (from.value || to.value) {
    chips.push(filterChip("date", t("outstanding.sourceSessionDate"), formatDateRangeText(dateRange.value)));
  }
  return chips;
});
const narrowed = computed(() => Boolean(projectId.value || from.value || to.value));
const noneAtAll = computed(
  () => !narrowed.value && counts.value !== undefined && counts.value.all + counts.value.unspecified === 0,
);
const emptyTitle = computed(() => {
  if (noneAtAll.value) return t("followUp.empty.all");
  return t(narrowed.value ? "followUp.empty.filtered" : EMPTY_TITLES[state.value]);
});

function filterLabel(filter: UserDecisionFilter): string {
  if (filter === "all") return t("followUp.all");
  return (filter === "unspecified" ? decisionUnmarkedVisual : decisionFollowUpVisual[filter]).label;
}

/** The words alone until the server has counted: no number is made up. */
function countedLabel(filter: UserDecisionFilter): string {
  const label = filterLabel(filter);
  if (!counts.value) return label;
  const count = formatCount(counts.value[filter]);
  const said = counts.value.doneSelfReported;
  return filter === "done" && said > 0
    ? t("followUp.doneCount", { state: label, count, said: formatCount(said) })
    : t("followUp.stateCount", { state: label, count });
}

/** A decision nobody's name is on has no state to tell, so its row says which work it is from. */
function rowOf(decision: ListedSessionDecision) {
  const standing = decisionStanding(decision);
  return {
    decision,
    visual: standing?.visual ?? decisionUnmarkedVisual,
    note: standing ? standing.note : (decision.sessionTitle ?? ""),
  };
}

function clearFilters(): void {
  projectId.value = "";
  dateRange.value = { from: "", to: "" };
}

function removeFilter(key: string): void {
  if (key === "project") projectId.value = "";
  else dateRange.value = { from: "", to: "" };
}

function read(id: string): void {
  refusal.value = "";
  choose(id);
}

function focusNewRow(id: string): void {
  focusRow(id);
}

function loadMore(): void {
  newRows.expect();
  void store.loadMore();
}

watch([state, projectId, from, to], () => (chosenId.value = ""), { flush: "sync" });
watch(index, (at) => {
  if (at >= 0) readingAt.value = at;
});
// A decision that left the list (its state changed) hands over to the one in its place.
watch(decisions, (now) => {
  if (!chosenId.value || now.some(({ id }) => id === chosenId.value)) return;
  chosenId.value = now[Math.min(readingAt.value, now.length - 1)]?.id ?? "";
});

onMounted(() => (active.value = true));
onBeforeUnmount(() => (active.value = false));
</script>

<template>
  <Workbench
    side-column
    data-testid="user-decisions-box"
    :reading="!wide && Boolean(reading)"
    :fullable="Boolean(reading) && !refusal"
  >
    <template #head>
      <PageHeader one-line>
        <!-- The line is there from the start, so the count does not push the page down as it arrives. -->
        <template #description>{{ loaded && !error ? listTotalText(foot) : "\u00a0" }}</template>
        <template #actions><ProjectFilterSelect v-model="projectId" scope="all" /></template>
      </PageHeader>
      <slot name="tabs" />
      <div class="user-decisions__filters">
        <slot name="subject" />
        <UiSelect v-model="state" :label="t('common.status')" default-value="open" :options="stateOptions" size="sm" />
        <UiDateRangeMenu v-model="dateRange" variant="button" icon-only :label="t('outstanding.sourceSessionDate')" />
      </div>
      <UiFilterChips :chips="filterChips" clearable @remove="removeFilter" @clear="clearFilters" />
      <p v-if="state === 'unknown' && settled && !error && decisions.length > 0" class="user-decisions__note">
        {{ t("followUp.unknownNote") }}
      </p>
    </template>

    <section id="sessions-panel-outstanding" ref="list" role="tabpanel" aria-labelledby="sessions-tab-outstanding">
      <UiFlash v-if="error" tone="danger" data-testid="user-decisions-error">
        {{ error }}
        <template #actions
          ><UiButton size="sm" @click="store.reload">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <UiSkeleton v-else-if="loading && !loaded" :count="4" :label="t('followUp.loading')" />
      <UiEmptyState
        v-else-if="nothingListed({ rows: decisions.length, read: settled })"
        :icon="PhQuestion"
        :title="emptyTitle"
        :description="noneAtAll ? t('followUp.empty.allNote') : undefined"
        data-testid="user-decisions-empty"
      >
        <template v-if="narrowed" #action>
          <UiButton @click="clearFilters">{{ t("common.clearFilters") }}</UiButton>
        </template>
      </UiEmptyState>
      <div v-else-if="decisions.length > 0" role="list" :aria-label="t('followUp.list')">
        <DatedRow
          v-for="{ decision, visual, note } in decisions.map(rowOf)"
          :key="decision.id"
          role="listitem"
          data-testid="user-decision"
          :data-decision-id="decision.id"
          :icon="visual.icon"
          :icon-label="visual.label"
          :tone="visual.tone"
          :title="decision.text"
          :meta="note"
          :at="decision.sessionCompletedAt ?? ''"
          :selected="wide && !refusal && decision.id === shownId"
          @select="read(decision.id)"
        />
      </div>
    </section>

    <template v-if="!error && decisions.length > 0" #foot>
      <GrowingListFoot name="user-decisions" :list="foot" @more="loadMore" />
    </template>

    <template v-if="refusal || (reading && !error)" #reader>
      <UiEmptyState v-if="refusal" :icon="PhClockCounterClockwise" :title="refusal" />
      <UserDecisionReader
        v-else-if="reading"
        :decision="reading"
        :position="{ index, total: foot.total, hasNext }"
        @step="step"
        @back="back"
        @open-session="emit('openSession', $event)"
      />
    </template>
  </Workbench>
</template>

<style scoped>
.user-decisions__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.user-decisions__filters > .ui-select {
  flex: 1 1 0;
}

.user-decisions__note {
  margin: var(--space-2) var(--space-2) 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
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
