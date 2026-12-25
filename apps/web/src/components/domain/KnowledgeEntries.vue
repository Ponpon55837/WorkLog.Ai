<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhBookOpen, PhCircleDashed, PhDotOutline, PhMagnifyingGlass, PhWarning, PhX } from "@phosphor-icons/vue";
import {
  KNOWLEDGE_CONVENTION_LIMIT,
  type KnowledgeKind,
  type KnowledgeRecord,
  type KnowledgeStatus,
} from "@work-intelligence/core";
import Workbench from "../layout/Workbench.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiButton from "../ui/UiButton.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiPagination from "../ui/UiPagination.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import AgentReviewFilter from "./AgentReviewFilter.vue";
import KnowledgeReader, { type KnowledgeAction } from "./KnowledgeReader.vue";
import { useKnowledgeActions } from "../../composables/useKnowledge";
import { useListReload } from "../../composables/useListReload";
import { useProjectGroups } from "../../composables/useProjectGroups";
import { useSelectedRecord } from "../../composables/useSelectedRecord";
import { useToast } from "../../composables/useToast";
import { useAgentReviewStore } from "../../stores/agent-review";
import { useKnowledgeStore } from "../../stores/knowledge";
import { useKnowledgeKindCountsStore } from "../../stores/knowledge-kind-counts";
import { useProjectsStore } from "../../stores/projects";
import { formatDate, formatRelative } from "../../utils/format";
import { knowledgeKindLabels, knowledgeStatusLabels } from "../../utils/labels";
import { stalenessUncheckedCount } from "../../utils/knowledge-trust";
import { knowledgeTrustVisual } from "../../utils/status";
import { t } from "../../i18n";

/** The one status choice stands for a status and at most one of the two narrowing flags. */
type ListView = KnowledgeStatus | "stale" | "unreported";

/** The record the address names (`?knowledge=`). */
const chosenId = defineModel<string>("chosen", { required: true });

const knowledgeStore = useKnowledgeStore();
const {
  knowledgeItems,
  knowledgePage,
  knowledgePageSize,
  knowledgePageInfo,
  knowledgeQuery,
  knowledgeKind,
  knowledgeProjectId,
  knowledgeStatus,
  knowledgeConvention,
  knowledgePossiblyStale,
  knowledgeUnreported,
  conventionCounts,
  knowledgeLoaded,
  knowledgeLoading,
  knowledgeError,
  knowledgeSkippedRecords,
  knowledgeHistoryRecord,
  knowledgeHistoryError,
} = storeToRefs(knowledgeStore);
const { loadKnowledge, retryKnowledge } = knowledgeStore;
const kindCountsStore = useKnowledgeKindCountsStore();
const { counts: kindCounts } = storeToRefs(kindCountsStore);
const projectsStore = useProjectsStore();
const { projectsLoaded } = storeToRefs(projectsStore);
const { filter: reviewFilter } = storeToRefs(useAgentReviewStore());
const {
  setKnowledgeStatus,
  openKnowledgeSession,
  openKnowledgeStaleSession,
  confirmKnowledge,
  setKnowledgeConvention,
  openKnowledgeEditor,
} = useKnowledgeActions();

const kinds = Object.keys(knowledgeKindLabels) as KnowledgeKind[];

// Address changes can start a second open before the first finishes; only the latest one may show or refuse.
let latestOpen = 0;

const { reloadNow } = useListReload({
  load: loadKnowledge,
  page: knowledgePage,
  filters: [
    knowledgeKind,
    knowledgeProjectId,
    knowledgeStatus,
    knowledgeConvention,
    knowledgePossiblyStale,
    knowledgeUnreported,
    knowledgePageSize,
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
  choose,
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
    knowledgePage,
    knowledgePageSize,
  ],
  rowAttribute: "data-knowledge-id",
});

/** A record outside the loaded page is served by the history read of the same id. */
const shown = computed(() => {
  const id = shownId.value;
  if (!id) return undefined;
  const listed = ordered.value.find((item) => item.id === id);
  if (listed) return listed;
  return knowledgeHistoryRecord.value?.id === id ? knowledgeHistoryRecord.value : undefined;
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
const hasFilters = computed(() =>
  Boolean(
    knowledgeQuery.value ||
    knowledgeKind.value ||
    knowledgeProjectId.value ||
    knowledgeConvention.value ||
    view.value !== "active",
  ),
);
/** The counts cover project and status; they would mislead beside the two narrower views. */
const countsShown = computed(() =>
  view.value === "active" || view.value === "archived" ? kindCounts.value : undefined,
);
const kindItems = computed(() => [
  { value: "" as const, label: t("common.allKinds") },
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
const uncheckedCount = computed(() => stalenessUncheckedCount(knowledgeItems.value));

function rowStates(item: KnowledgeRecord): string[] {
  return [
    item.conventionConfirmedAt ? t("knowledge.convention") : "",
    item.status !== "active" ? knowledgeStatusLabels[item.status] : "",
    item.review ? knowledgeTrustVisual.needsReview.label : "",
    item.possiblyStale ? knowledgeTrustVisual.possiblyStale.label : "",
    item.stalenessUnchecked && !item.possiblyStale ? knowledgeTrustVisual.stalenessUnchecked.label : "",
  ].filter(Boolean);
}

function rowState(item: KnowledgeRecord) {
  if (item.review || item.possiblyStale) return { icon: PhWarning, tone: "knowledge-row__state--attention" };
  if (item.stalenessUnchecked) return { icon: PhCircleDashed, tone: "knowledge-row__state--attention" };
  return { icon: PhDotOutline, tone: "" };
}

function showFirstUnchecked(): void {
  const item = ordered.value.find((entry) => entry.stalenessUnchecked && !entry.possiblyStale);
  if (item) choose(item.id);
}

function clearFilters(): void {
  knowledgeQuery.value = "";
  knowledgeKind.value = "";
  knowledgeProjectId.value = "";
  knowledgeConvention.value = "";
  view.value = "active";
}

function rejectChosen(message: string): void {
  chosenId.value = "";
  useToast().showToast(message, "danger");
}

/** Loads who reported on the shown record; a record the address names must exist in the project it names. */
async function openShown(): Promise<void> {
  const request = ++latestOpen;
  const id = shownId.value;
  if (!id) {
    knowledgeStore.closeKnowledgeHistory();
    return;
  }
  if (!projectsLoaded.value) return;
  const listed = ordered.value.find((item) => item.id === id);
  // A record the loaded page lacks cannot be told apart from a slow list until the list has answered.
  if (!listed && !knowledgeLoaded.value) return;
  const named = id === chosenId.value ? knowledgeProjectId.value : "";
  const projectId = named || listed?.projectId || "";
  const lookup = await projectsStore.findTrackedProject(projectId);
  if (request !== latestOpen) return;
  if (lookup.outcome === "unchecked") {
    useToast().showToast(t("knowledge.couldNotCheckKnowledgeProject"), "danger");
    return;
  }
  if (lookup.outcome === "not_tracked") {
    knowledgeProjectId.value = "";
    rejectChosen(t("knowledge.knowledgeProjectNotFound"));
    return;
  }
  const item = await knowledgeStore.loadKnowledgeHistory(id, lookup.project.rootPath);
  if (request !== latestOpen) return;
  if (!item || item.id !== id || item.projectId !== projectId) {
    rejectChosen(knowledgeHistoryError.value || t("knowledge.knowledgeGone"));
  }
}

function onAction(action: KnowledgeAction, item: KnowledgeRecord): void {
  if (action === "confirm") {
    void confirmKnowledge(item);
  } else if (action === "stale-source") {
    void openKnowledgeStaleSession(item);
  } else if (action === "edit") {
    openKnowledgeEditor(item);
  } else if (action === "convention") {
    void setKnowledgeConvention(item, !item.conventionConfirmedAt);
  } else if (action === "source") {
    void openKnowledgeSession(item);
  } else {
    void setKnowledgeStatus(item, item.status === "active" ? "archived" : "active");
  }
}

watch(
  [shownId, chosenId, knowledgeProjectId, projectsLoaded, knowledgeLoaded],
  (next, previous) => {
    // Choosing the record already shown, or the list answering after it opened, reads nothing again.
    if (previous[0] === next[0] && previous[2] === next[2] && knowledgeHistoryRecord.value?.id === next[0]) return;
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
  <Workbench :reading="Boolean(chosenId)" :reader-label="t('knowledge.recordContent')">
    <template #head>
      <slot name="head" />
      <form class="entries__search" role="search" @submit.prevent="reloadNow">
        <UiTextInput
          v-model="knowledgeQuery"
          class="entries__search-input"
          type="search"
          :icon="PhMagnifyingGlass"
          :label="t('knowledge.searchKnowledge')"
          :placeholder="t('knowledge.searchTitleBodyTagsOr')"
        />
        <UiIconButton v-if="hasFilters" :icon="PhX" :label="t('common.clearFilters')" @click="clearFilters" />
      </form>
      <div class="entries__filters">
        <UiSelect v-model="knowledgeKind" :label="t('common.kind')" default-value="" :options="kindItems" size="sm" />
        <UiSelect v-model="view" :label="t('common.status')" default-value="active" :options="viewItems" size="sm" />
        <UiSelect
          v-model="knowledgeConvention"
          :label="t('knowledge.convention')"
          default-value=""
          :options="conventionItems"
          size="sm"
        />
      </div>
      <AgentReviewFilter v-model="reviewFilter" :pending-label="t('knowledge.reviewFilterAllKnowledge')" />
    </template>

    <div
      id="knowledge-panel-list"
      ref="list"
      role="tabpanel"
      aria-labelledby="knowledge-tab-list"
      class="entries__panel"
    >
      <UiFlash v-if="knowledgeError" tone="danger">
        {{ knowledgeError }}
        <template #actions
          ><UiButton size="sm" @click="retryKnowledge">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <UiFlash v-else-if="knowledgeSkippedRecords > 0" tone="attention" data-testid="knowledge-search-incomplete">
        {{ t("common.searchSkippedRecords", { count: knowledgeSkippedRecords }) }}
      </UiFlash>
      <p v-if="uncheckedCount > 0" class="entries__notice" data-testid="knowledge-staleness-unchecked-notice">
        {{ t("knowledge.stalenessUncheckedNotice", { count: uncheckedCount }) }}
        <UiButton variant="link" size="sm" @click="showFirstUnchecked">{{
          t("knowledge.showUncheckedRecord")
        }}</UiButton>
      </p>
      <UiSkeleton
        v-if="knowledgeLoading && knowledgeItems.length === 0"
        :count="4"
        :label="t('knowledge.loadingKnowledge')"
      />
      <UiEmptyState
        v-else-if="knowledgeLoaded && knowledgeItems.length === 0"
        :icon="PhBookOpen"
        :title="hasFilters ? t('knowledge.noKnowledgeMatchesTheFilters') : t('knowledge.noConfirmedKnowledgeYet')"
        :description="hasFilters ? t('common.adjustTheSearchOrFilters') : t('knowledge.itemsAppearHereOnceThe')"
      >
        <template v-if="hasFilters" #action
          ><UiButton @click="clearFilters">{{ t("common.clearFilters") }}</UiButton></template
        >
      </UiEmptyState>
      <div v-else role="group" :aria-label="t('knowledge.workKnowledgeList')">
        <section v-for="group in grouped" :key="group.projectId">
          <h3 class="entries__group">{{ group.name }}</h3>
          <ul class="entries__rows">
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
              <template #leading>
                <component :is="rowState(item).icon" :size="18" :class="rowState(item).tone" aria-hidden="true" />
              </template>
              <template #meta>
                <template v-for="state in rowStates(item)" :key="state"
                  ><span>{{ state }}</span> ·
                </template>
                {{ item.body.split("\n")[0] }}
              </template>
              <template #trailing>
                <span class="entries__kind">{{ knowledgeKindLabels[item.kind] }}</span>
              </template>
            </UiBoxRow>
          </ul>
        </section>
      </div>
      <p v-if="kindSummary" class="entries__summary" data-testid="knowledge-kind-summary">{{ kindSummary }}</p>
    </div>

    <template v-if="knowledgeLoaded && knowledgePageInfo.total > 0" #foot>
      <UiPagination
        v-model:page-size="knowledgePageSize"
        :page-info="knowledgePageInfo"
        :size-label="t('knowledge.knowledgePerPage')"
        @page="knowledgePage = $event"
      />
    </template>

    <template #reader>
      <KnowledgeReader
        v-if="shown"
        :item="shown"
        :convention-count="conventionCounts[shown.projectId] ?? 0"
        :convention-full="(conventionCounts[shown.projectId] ?? 0) >= KNOWLEDGE_CONVENTION_LIMIT"
        :position="index + 1"
        :total="ordered.length"
        :has-previous="hasPrevious"
        :has-next="hasNext"
        :backable="!wide"
        @action="onAction"
        @previous="step(-1)"
        @next="step(1)"
        @back="backToList"
      />
      <UiSkeleton v-else-if="shownId" variant="text" :count="6" />
      <UiEmptyState v-else :icon="PhBookOpen" :title="t('knowledge.chooseARecord')" />
    </template>

    <template v-if="shown" #side>
      <dl class="entries__facts">
        <dt>{{ t("common.project") }}</dt>
        <dd>{{ shown.projectName ?? shown.projectId }}</dd>
        <dt>{{ t("common.kind") }}</dt>
        <dd>{{ knowledgeKindLabels[shown.kind] }}</dd>
        <dt>{{ t("knowledge.updatedLabel") }}</dt>
        <dd>
          <time :datetime="shown.updatedAt" :title="formatDate(shown.updatedAt)">{{
            formatRelative(shown.updatedAt)
          }}</time>
        </dd>
      </dl>
    </template>
  </Workbench>
</template>

<style scoped>
.entries__search,
.entries__filters {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.entries__filters > * {
  flex: 1 1 0;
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

.entries__group,
.entries__summary {
  padding: var(--space-3) var(--space-2) var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 400;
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

.knowledge-row__state--attention {
  color: var(--attention);
}

.entries__facts {
  display: grid;
  gap: var(--space-1);
  margin: 0;
}

.entries__facts dt {
  margin-top: var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.entries__facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
