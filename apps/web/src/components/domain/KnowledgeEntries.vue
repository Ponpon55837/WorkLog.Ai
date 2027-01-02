<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhBookOpen, PhMagnifyingGlass, PhSlidersHorizontal, PhWarning, PhX } from "@phosphor-icons/vue";
import {
  KNOWLEDGE_CONVENTION_LIMIT,
  type KnowledgeKind,
  type KnowledgeRecord,
  type KnowledgeStatus,
} from "@work-intelligence/core";
import Workbench from "../layout/Workbench.vue";
import { PhDotOutlineFill } from "../ui/filledIcons";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiButton from "../ui/UiButton.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import RecordFacts from "./RecordFacts.vue";
import GrowingListFoot from "./GrowingListFoot.vue";
import KnowledgeListTitle from "./KnowledgeListTitle.vue";
import KnowledgeReader from "./KnowledgeReader.vue";
import PendingNotice from "./PendingNotice.vue";
import { useKnowledgeRecordAction } from "../../composables/useKnowledgeRecordAction";
import { useFirstNewRow } from "../../composables/useFirstNewRow";
import { useListReload } from "../../composables/useListReload";
import { useProjectGroups } from "../../composables/useProjectGroups";
import { useSelectedRecord } from "../../composables/useSelectedRecord";
import { useToast } from "../../composables/useToast";
import { useKnowledgeStore } from "../../stores/knowledge";
import { useKnowledgeKindCountsStore } from "../../stores/knowledge-kind-counts";
import { useProjectsStore } from "../../stores/projects";
import { knowledgeKindLabels, knowledgeStatusLabels } from "../../utils/labels";
import { knowledgeTrustVisual } from "../../utils/status";
import { firstSentence } from "../../utils/format";
import { knowledgeFacts } from "../../utils/record-facts";
import { nothingListed } from "../../utils/nothing-listed";
import { t } from "../../i18n";

/** The one status choice stands for a status and at most one of the two narrowing flags. */
type ListView = KnowledgeStatus | "stale" | "unreported";

/** The record the address names (`?knowledge=`). */
const chosenId = defineModel<string>("chosen", { required: true });

const knowledgeStore = useKnowledgeStore();
const {
  knowledgeItems,
  knowledgeRows,
  knowledgeFoot,
  knowledgeQuery,
  knowledgeKind,
  knowledgeProjectId,
  knowledgeStatus,
  knowledgeConvention,
  knowledgePossiblyStale,
  knowledgeUnreported,
  knowledgeTotals,
  conventionCounts,
  knowledgeLoaded,
  knowledgeSettled,
  knowledgeLoading,
  knowledgeError,
  knowledgePending,
  openedKnowledge,
  knowledgeHistoryError,
  knowledgeHistoryUnread,
} = storeToRefs(knowledgeStore);
const { loadKnowledge, loadMoreKnowledge, retryKnowledge } = knowledgeStore;
const kindCountsStore = useKnowledgeKindCountsStore();
const { counts: kindCounts } = storeToRefs(kindCountsStore);
const projectsStore = useProjectsStore();
const { projectsLoaded, projectsFailed } = storeToRefs(projectsStore);
const onAction = useKnowledgeRecordAction();

const kinds = Object.keys(knowledgeKindLabels) as KnowledgeKind[];

const { reloadNow } = useListReload({
  load: loadKnowledge,
  rows: knowledgeRows,
  filters: [
    knowledgeKind,
    knowledgeProjectId,
    knowledgeStatus,
    knowledgeConvention,
    knowledgePossiblyStale,
    knowledgeUnreported,
  ],
  search: knowledgeQuery,
});
const { groups: grouped, ordered } = useProjectGroups(() => knowledgeItems.value);
const {
  list,
  shownId,
  index,
  hasPrevious,
  hasNext,
  wide,
  refusal,
  choose,
  refuse,
  focusRow,
  step,
  back: backToList,
} = useSelectedRecord({
  chosenId,
  ids: () => ordered.value.map((item) => item.id),
  scope: [
    knowledgeQuery,
    knowledgeKind,
    knowledgeProjectId,
    knowledgeStatus,
    knowledgeConvention,
    knowledgePossiblyStale,
    knowledgeUnreported,
  ],
  settled: () => knowledgeSettled.value,
  rowAttribute: "data-knowledge-id",
  more: { has: () => knowledgeFoot.value.hasMore, load: loadMoreKnowledge },
});

const newRows = useFirstNewRow(() => knowledgeItems.value.map((item) => item.id), focusRow);
const searchForm = useTemplateRef<HTMLFormElement>("searchForm");
const searchOpen = ref(false);

// Address changes can start a second open before the first finishes; only the latest one may show or refuse.
let latestOpen = 0;
/** Why the named record could not be read just now. */
const unread = ref("");

/** A record outside the loaded rows is served by the history read of the same id. */
const shown = computed(() => {
  const id = shownId.value;
  if (!id) return undefined;
  const listed = ordered.value.find((item) => item.id === id);
  if (listed) return listed;
  return openedKnowledge.value?.id === id ? openedKnowledge.value : undefined;
});
const view = computed<ListView>({
  get: () =>
    knowledgePossiblyStale.value ? "stale" : knowledgeUnreported.value ? "unreported" : knowledgeStatus.value,
  set: (value) => {
    knowledgeStatus.value = value === "archived" ? "archived" : "active";
    knowledgePossiblyStale.value = value === "stale" ? "only" : "";
    knowledgeUnreported.value = value === "unreported" ? "only" : "";
  },
});
const awaitingRows = computed(() => !knowledgeSettled.value && !knowledgeError.value);
const searchShown = computed(() => searchOpen.value || knowledgeQuery.value !== "");
/** What this column narrows itself; the project is chosen above it and shows there. */
const narrowed = computed(() =>
  Boolean(knowledgeQuery.value || knowledgeKind.value || knowledgeConvention.value || view.value !== "active"),
);
const hasFilters = computed(() => narrowed.value || Boolean(knowledgeProjectId.value));
/** The counts cover project and status; they would mislead beside the two narrower views. */
const countsShown = computed(() =>
  view.value === "active" || view.value === "archived" ? kindCounts.value : undefined,
);
const kindItems = computed(() => [
  { value: "" as const, label: t("knowledge.allKinds") },
  ...kinds.map((kind) => ({
    value: kind,
    label: countsShown.value
      ? t("knowledge.kindCount", { kind: knowledgeKindLabels[kind], count: countsShown.value[kind] })
      : knowledgeKindLabels[kind],
  })),
]);
const kindSummary = computed(() => {
  const counts = countsShown.value;
  if (!counts || knowledgeKind.value || knowledgeQuery.value) return "";
  return kinds
    .filter((kind) => counts[kind] > 0)
    .map((kind) => t("knowledge.kindCount", { kind: knowledgeKindLabels[kind], count: counts[kind] }))
    .join(t("common.listSeparator"));
});
const viewItems = computed(() => [
  { value: "active" as const, label: knowledgeStatusLabels.active },
  { value: "stale" as const, label: knowledgeTrustVisual.possiblyStale.label },
  { value: "unreported" as const, label: t("knowledge.unreported") },
  { value: "archived" as const, label: knowledgeStatusLabels.archived },
]);
const conventionItems = computed(() => {
  const count = knowledgeProjectId.value ? (conventionCounts.value[knowledgeProjectId.value] ?? 0) : undefined;
  return [
    { value: "" as const, label: t("knowledge.conventionFilterAll") },
    {
      value: "only" as const,
      label:
        count === undefined
          ? t("knowledge.convention")
          : t("knowledge.conventionWithCounter", { count, limit: KNOWLEDGE_CONVENTION_LIMIT }),
    },
  ];
});

/** What the row's mark stands for; the words are on hover, for a screen reader and in the reader. */
function rowMarkLabel(item: KnowledgeRecord): string {
  return [
    item.review ? knowledgeTrustVisual.needsReview.label : "",
    item.possiblyStale ? knowledgeTrustVisual.possiblyStale.label : "",
    item.forkedWith ? t("knowledge.fork.mark", { count: item.forkedWith.total }) : "",
  ]
    .filter(Boolean)
    .join(t("common.listSeparator"));
}

function rowText(item: KnowledgeRecord): string {
  return [
    item.conventionConfirmedAt ? t("knowledge.convention") : "",
    item.status !== "active" ? knowledgeStatusLabels[item.status] : "",
    item.forkedWith ? t("knowledge.fork.mark", { count: item.forkedWith.total }) : "",
    firstSentence(item.body),
  ]
    .filter(Boolean)
    .join(" · ");
}

function rowState(item: KnowledgeRecord) {
  if (item.review || item.possiblyStale || item.forkedWith) return { icon: PhWarning, tone: "tone-attention" };
  return { icon: PhDotOutlineFill, tone: "" };
}

function loadMore(): void {
  newRows.expect();
  void loadMoreKnowledge();
}

function clearFilters(): void {
  knowledgeQuery.value = "";
  knowledgeKind.value = "";
  knowledgeProjectId.value = "";
  knowledgeConvention.value = "";
  view.value = "active";
  searchOpen.value = false;
}

/** Opening puts the caret in the box; closing drops what was typed, so nothing narrows the list from out of sight. */
async function toggleSearch(): Promise<void> {
  if (searchShown.value) {
    searchOpen.value = false;
    knowledgeQuery.value = "";
    return;
  }
  searchOpen.value = true;
  await nextTick();
  searchForm.value?.querySelector("input")?.focus();
}

function rejectChosen(message: string): void {
  refuse(message);
  useToast().showToast(message, "danger");
}

/** The named record stays named; the reader says why it is not on show. */
function reportUnread(message: string): void {
  unread.value = message;
  useToast().showToast(message, "danger");
}

/** Loads who reported on the shown record; a record the address names must exist in the project it names. */
async function openShown(): Promise<void> {
  const request = ++latestOpen;
  unread.value = "";
  const id = shownId.value;
  if (!id) {
    knowledgeStore.closeKnowledgeHistory();
    return;
  }
  if (!projectsLoaded.value) return;
  const listed = ordered.value.find((item) => item.id === id);
  // A record the loaded rows lack cannot be told apart from a slow list until the list has answered.
  if (awaitingRows.value || (!listed && !knowledgeLoaded.value)) return;
  const named = id === chosenId.value ? knowledgeProjectId.value : "";
  const projectId = named || listed?.projectId || "";
  const lookup = await projectsStore.findTrackedProject(projectId);
  if (request !== latestOpen) return;
  if (lookup.outcome === "unchecked") {
    reportUnread(t("knowledge.couldNotCheckKnowledgeProject"));
    return;
  }
  if (lookup.outcome === "not_tracked") {
    knowledgeProjectId.value = "";
    rejectChosen(t("knowledge.knowledgeProjectNotFound"));
    return;
  }
  const item = await knowledgeStore.loadKnowledgeHistory(id, lookup.project.rootPath);
  if (request !== latestOpen) return;
  if (!item && knowledgeHistoryUnread.value) {
    reportUnread(knowledgeHistoryError.value);
  } else if (!item || item.id !== id || item.projectId !== projectId) {
    rejectChosen(knowledgeHistoryError.value || t("knowledge.knowledgeGone"));
  }
}

watch(
  [shownId, chosenId, knowledgeProjectId, projectsLoaded, awaitingRows],
  (next, previous) => {
    // Choosing the record already shown, or the list answering after it opened, reads nothing again.
    if (previous[0] === next[0] && previous[2] === next[2] && openedKnowledge.value?.id === next[0]) return;
    void openShown();
  },
  { immediate: true },
);

onMounted(() => {
  knowledgeStore.setKnowledgeListActive(true);
  knowledgeStore.setConventionsActive(true);
});
onBeforeUnmount(() => {
  latestOpen += 1;
  knowledgeStore.setKnowledgeListActive(false);
  knowledgeStore.setConventionsActive(false);
  knowledgeStore.closeKnowledgeHistory();
});
</script>

<template>
  <Workbench facts :reading="Boolean(chosenId)" :reader-label="t('knowledge.recordContent')" :fullable="Boolean(shown)">
    <template #head>
      <slot name="head" />
      <div class="entries__filters">
        <UiSelect v-model="knowledgeKind" :label="t('common.kind')" default-value="" :options="kindItems" />
        <UiSelect v-model="view" :label="t('common.status')" default-value="active" :options="viewItems" />
        <UiSelect
          v-model="knowledgeConvention"
          :label="t('knowledge.convention')"
          default-value=""
          :options="conventionItems"
        />
        <!-- Narrowing this list by text is a filter: searching everything is the box above the column. -->
        <UiIconButton
          class="entries__tool"
          :icon="PhSlidersHorizontal"
          :label="t('sessions.moreFilters')"
          :aria-expanded="searchShown"
          @click="toggleSearch"
        />
        <UiIconButton
          v-if="narrowed"
          class="entries__tool"
          :icon="PhX"
          :label="t('common.clearFilters')"
          @click="clearFilters"
        />
      </div>
      <form v-if="searchShown" ref="searchForm" class="entries__search" role="search" @submit.prevent="reloadNow">
        <UiTextInput
          v-model="knowledgeQuery"
          class="entries__search-input"
          type="search"
          :icon="PhMagnifyingGlass"
          :label="t('knowledge.searchKnowledge')"
          :placeholder="t('knowledge.searchTitleBodyTagsOr')"
        />
      </form>
    </template>

    <div
      id="knowledge-panel-list"
      ref="list"
      role="tabpanel"
      aria-labelledby="knowledge-tab-list"
      class="entries__panel"
    >
      <KnowledgeListTitle
        :title="t('knowledge.entries')"
        :total="knowledgeTotals?.total"
        :matched="knowledgeTotals?.matched"
      />
      <UiFlash v-if="knowledgeError" tone="danger">
        {{ knowledgeError }}
        <template #actions
          ><UiButton size="sm" @click="retryKnowledge">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <!-- A list of the possibly stale alone is itself short of records. -->
      <PendingNotice
        v-if="knowledgePending"
        :reason="knowledgePending"
        :staleness="knowledgePossiblyStale !== 'only'"
      />
      <UiSkeleton
        v-if="knowledgeLoading && knowledgeItems.length === 0"
        :count="4"
        :label="t('knowledge.loadingKnowledge')"
      />
      <UiEmptyState
        v-else-if="nothingListed({ rows: knowledgeItems.length, read: knowledgeSettled, error: knowledgeError })"
        :icon="PhBookOpen"
        :title="hasFilters ? t('knowledge.noKnowledgeMatchesTheFilters') : t('knowledge.noConfirmedKnowledgeYet')"
        :description="hasFilters ? t('common.adjustTheSearchOrFilters') : t('knowledge.itemsAppearHereOnceThe')"
      >
        <template v-if="hasFilters" #action
          ><UiButton @click="clearFilters">{{ t("common.clearFilters") }}</UiButton></template
        >
      </UiEmptyState>
      <div v-else-if="knowledgeItems.length > 0" role="group" :aria-label="t('knowledge.workKnowledgeList')">
        <section v-for="group in grouped" :key="group.projectId">
          <h2 class="entries__group">{{ group.name }}</h2>
          <ul class="entries__rows knowledge-rows">
            <UiBoxRow
              v-for="item in group.items"
              :key="item.id"
              tag="li"
              class="entries__row"
              data-testid="knowledge-row"
              :data-knowledge-id="item.id"
              clickable
              :selected="item.id === shownId"
              :title="item.title"
              @select="choose(item.id)"
            >
              <template #title
                ><span class="knowledge-rows__title" :title="item.title">{{ item.title }}</span></template
              >
              <template #leading>
                <component
                  :is="rowState(item).icon"
                  :size="18"
                  :class="rowState(item).tone"
                  :role="rowMarkLabel(item) ? 'img' : undefined"
                  :aria-label="rowMarkLabel(item) || undefined"
                  :aria-hidden="rowMarkLabel(item) ? undefined : true"
                />
              </template>
              <template #meta>{{ rowText(item) }}</template>
              <template #trailing>
                <span class="entries__kind">{{ knowledgeKindLabels[item.kind] }}</span>
              </template>
            </UiBoxRow>
          </ul>
        </section>
      </div>
      <p v-if="kindSummary" class="entries__summary" data-testid="knowledge-kind-summary">{{ kindSummary }}</p>
    </div>

    <template v-if="knowledgeItems.length > 0" #foot>
      <GrowingListFoot name="knowledge" :list="knowledgeFoot" undated @more="loadMore" />
    </template>

    <template #reader>
      <KnowledgeReader
        v-if="shown"
        :item="shown"
        :convention-count="conventionCounts[shown.projectId] ?? 0"
        :convention-full="(conventionCounts[shown.projectId] ?? 0) >= KNOWLEDGE_CONVENTION_LIMIT"
        :position="index + 1"
        :total="knowledgeFoot.total"
        :has-previous="hasPrevious"
        :has-next="hasNext"
        :unread="Boolean(unread || refusal) || projectsFailed"
        :backable="!wide"
        @action="onAction"
        @previous="step(-1)"
        @next="step(1)"
        @back="backToList"
      />
      <UiSkeleton v-else-if="shownId && !unread" variant="text" :count="6" />
      <UiEmptyState v-else :icon="PhBookOpen" :title="refusal || unread || t('knowledge.chooseARecord')" />
    </template>

    <template v-if="shown" #side>
      <RecordFacts :facts="knowledgeFacts(shown)" placement="beside" />
    </template>
  </Workbench>
</template>

<style scoped>
.entries__search,
.entries__filters {
  display: flex;
  gap: var(--space-2);
}

/* One line down to a phone's width: the choices give way, the two icons keep their size. */
.entries__filters > * {
  flex: 1 1 0;
  min-width: 0;
}

.entries__filters :deep(select) {
  padding-inline: var(--space-2) var(--space-6);
  white-space: nowrap;
}

.entries__filters > .entries__tool {
  flex: none;
}

.entries__search {
  margin-top: var(--space-2);
}

.entries__search-input {
  flex: 1;
  min-width: 0;
}

.entries__notice {
  padding: var(--space-2);
  color: var(--attention);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.entries__group {
  padding: var(--space-3) var(--space-2) var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}

.entries__summary {
  padding: var(--space-4) var(--space-2);
  color: var(--fg-muted);
}

.entries__rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

/* The browser skips drawing rows out of sight; unlike a virtualized list it keeps the scroll position on refetch. */
.entries__row {
  content-visibility: auto;
  contain-intrinsic-size: auto 56px;
}

.entries__kind {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.tone-attention {
  color: var(--attention);
}
</style>

<style scoped src="./knowledge-rows.css"></style>
