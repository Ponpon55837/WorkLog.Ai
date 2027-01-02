<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhArticle, PhCaretRight, PhSparkle } from "@phosphor-icons/vue";
import { knowledgePageLimits, type ProjectRecord } from "@work-intelligence/core";
import Workbench from "../layout/Workbench.vue";
import { PhCircleHalfFill, PhDotOutlineFill } from "../ui/filledIcons";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiButton from "../ui/UiButton.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import AgentHandoffNotice from "./AgentHandoffNotice.vue";
import KnowledgeListTitle from "./KnowledgeListTitle.vue";
import KnowledgePageEditorDialog from "./KnowledgePageEditorDialog.vue";
import RecordFacts from "./RecordFacts.vue";
import ReaderBackButton from "../layout/ReaderBackButton.vue";
import KnowledgePageReader from "./KnowledgePageReader.vue";
import KnowledgePageRequestDialog from "./KnowledgePageRequestDialog.vue";
import {
  MISSING_PAGE as MISSING,
  useChosenPageRow,
  useKnowledgePageRows,
  type PageRow,
} from "../../composables/useKnowledgePageRows";
import { useProjectGroups } from "../../composables/useProjectGroups";
import { useSelectedRecord } from "../../composables/useSelectedRecord";
import { useToast } from "../../composables/useToast";
import { useKnowledgePagesStore } from "../../stores/knowledge-pages";
import { errorMessage, firstSentence } from "../../utils/format";
import { knowledgePageFacts, knowledgePageUpkeepFacts } from "../../utils/record-facts";
import { knowledgePageStatusVisual, requestStatus } from "../../utils/status";
import { nothingListed } from "../../utils/nothing-listed";
import { t } from "../../i18n";

const props = defineProps<{ projects: readonly ProjectRecord[] }>();
const projectId = defineModel<string>("projectId", { required: true });

const pagesStore = useKnowledgePagesStore();
const { pages, pagesLoading, pagesLoaded, pagesError, openPage, shownVersionId, shownVersion } =
  storeToRefs(pagesStore);
const { showToast } = useToast();
const chosenId = useChosenPageRow();
const { statusFilter, statusItems, rows, filteredRows, orderedRows, projectsById, projectName } = useKnowledgePageRows({
  pages,
  loaded: pagesLoaded,
  projects: () => props.projects,
  projectId,
});
const { groups, ordered } = useProjectGroups(() => orderedRows.value);
const {
  list,
  shownId,
  index,
  hasPrevious,
  hasNext,
  refusal,
  choose,
  refuse,
  step,
  back: backToList,
  wide,
} = useSelectedRecord({
  chosenId,
  ids: () => ordered.value.map((row) => row.key),
  scope: [projectId, statusFilter],
  settled: () => pagesLoaded.value,
  rowAttribute: "data-page-key",
  dropMissing: true,
});

const reader = useTemplateRef<InstanceType<typeof KnowledgePageReader>>("reader");
const requestDialogOpen = ref(false);
const editorOpen = ref(false);
const requesting = ref(false);

const waitingCount = computed(() => pages.value.filter((page) => page.updateRequestedAt).length);
const shownMissing = computed(() =>
  shownId.value.startsWith(MISSING) ? ordered.value.find((row) => row.key === shownId.value) : undefined,
);

/** What the page asks for, the one a row has room to say; empty when it can be read as it is. */
function rowNeed(row: PageRow): string {
  if (row.page?.updateRequestedAt) return t("knowledge.updateRequested");
  if (row.page?.status === "has_new_data") return knowledgePageStatusVisual.has_new_data.label;
  if (row.page?.needsReview) return t("knowledge.sourcesNeedChecking");
  if (row.page && knowledgePageLimits(row.page.sections).splitSuggestion) return t("knowledge.fillingUp");
  return "";
}

function rowState(row: PageRow): string {
  if (row.page?.version && row.page.status !== "empty")
    return rowNeed(row) || t("knowledge.version", { version: row.page.version });
  return rowNeed(row) || knowledgePageStatusVisual[row.page?.status ?? "missing"].label;
}

function rowIcon(row: PageRow) {
  if (rowNeed(row)) return PhCircleHalfFill;
  return row.page?.version ? PhDotOutlineFill : knowledgePageStatusVisual[row.page?.status ?? "missing"].icon;
}

/** What the page says first; one that says nothing yet is known by its question. */
function rowText(row: PageRow): string {
  return firstSentence(row.page?.sections[0]?.content ?? "") || row.question;
}

async function requestCreation(row: PageRow): Promise<void> {
  const project = projectsById.value.get(row.projectId);
  if (!project) {
    showToast(t("knowledge.couldNotFindTheTrackedProjectThisKnowledge"), "danger");
    return;
  }
  requesting.value = true;
  try {
    const result = await pagesStore.requestUpdate({ projectRoot: project.rootPath, slug: row.slug });
    if (result.outcome === "knowledge_page_update_requested") {
      showToast(t("knowledge.pageUpdateRequested", { title: row.title }), "success");
    } else {
      showToast(result.reason ?? t("knowledge.couldNotRequestAnUpdate"), "danger");
    }
  } catch (error) {
    showToast(errorMessage(error, t("knowledge.couldNotRequestAnUpdate")), "danger");
  } finally {
    requesting.value = false;
  }
}

watch(
  shownId,
  (id) => {
    pagesStore.previewPage(id && !id.startsWith(MISSING) ? id : null);
    // The editor saves to the page on show, so a draft must not stay open when another page takes its place.
    editorOpen.value = false;
  },
  { immediate: true },
);

watch(
  () => pagesStore.unopened,
  (reason) => {
    if (!reason) return;
    refuse(reason);
    pagesStore.unopened = "";
  },
  { immediate: true },
);

onBeforeUnmount(() => pagesStore.previewPage(null));
</script>

<template>
  <Workbench
    facts
    :reading="Boolean(chosenId)"
    :reader-label="t('knowledge.recordContent')"
    :fullable="Boolean(openPage)"
  >
    <template #head>
      <slot name="head" />
      <div class="pages__filters">
        <UiSelect v-model="statusFilter" :label="t('common.status')" default-value="all" :options="statusItems" />
      </div>
    </template>

    <div
      id="knowledge-panel-pages"
      ref="list"
      role="tabpanel"
      aria-labelledby="knowledge-tab-pages"
      data-testid="knowledge-pages"
    >
      <KnowledgeListTitle
        :title="t('common.knowledgePages')"
        :total="pagesLoaded ? rows.length : undefined"
        :matched="statusFilter === 'all' ? undefined : filteredRows.length"
      />
      <UiFlash v-if="pagesError" tone="danger">{{ pagesError }}</UiFlash>
      <div v-if="waitingCount > 0" class="pages__handoff" data-testid="knowledge-pages-handoff">
        <AgentHandoffNotice
          :status="requestStatus.pending"
          :message="t('knowledge.knowledgePagesAreWaitingFor', { waitingCount })"
          :command="t('knowledge.pagesCommand')"
        />
      </div>

      <UiSkeleton v-if="pagesLoading && rows.length === 0" :count="3" :label="t('knowledge.loadingKnowledgePages')" />
      <UiEmptyState
        v-else-if="nothingListed({ rows: rows.length, read: pagesLoaded, error: pagesError })"
        :icon="PhArticle"
        :title="t('knowledge.noKnowledgePagesYet')"
        :description="t('knowledge.chooseAProjectToHave')"
      />
      <UiEmptyState
        v-else-if="rows.length > 0 && filteredRows.length === 0"
        :icon="PhArticle"
        :title="t('knowledge.noKnowledgePagesWithThis')"
        :description="t('knowledge.changeTheStatusFilterTo')"
      />
      <div v-else-if="rows.length > 0" role="group" :aria-label="t('knowledge.knowledgePageList')">
        <section v-for="group in groups" :key="group.projectId">
          <h2 class="pages__group">{{ group.name }}</h2>
          <ul class="pages__rows knowledge-rows">
            <UiBoxRow
              v-for="row in group.items"
              :key="row.key"
              tag="li"
              data-testid="knowledge-page-row"
              :data-page-key="row.key"
              clickable
              :selected="row.key === shownId"
              :title="row.title"
              @select="choose(row.key)"
            >
              <template #title
                ><span class="knowledge-rows__title" :title="row.title">{{ row.title }}</span></template
              >
              <template #leading>
                <component :is="rowIcon(row)" :size="18" aria-hidden="true" />
              </template>
              <template #meta>{{ rowText(row) }}</template>
              <template #trailing>
                <span class="pages__state">{{ rowState(row) }}</span>
              </template>
            </UiBoxRow>
          </ul>
        </section>
      </div>
      <button
        type="button"
        class="list-entry"
        :disabled="projects.length === 0"
        :title="projects.length === 0 ? t('projects.noTrackedProjects') : undefined"
        @click="requestDialogOpen = true"
      >
        {{ t("knowledge.newPageRow") }}
        <PhCaretRight :size="18" aria-hidden="true" />
      </button>
    </div>

    <template #reader>
      <article v-if="shownMissing" class="pages__missing" data-testid="knowledge-page-reader">
        <ReaderBackButton
          v-if="!wide"
          class="pages__missing-back"
          :label="t('knowledge.backToList')"
          @click="backToList"
        />
        <h2>{{ shownMissing.title }}</h2>
        <p>{{ shownMissing.question }}</p>
        <p>{{ t("common.notCreatedYet") }}</p>
        <UiButton variant="primary" :icon="PhSparkle" :loading="requesting" @click="requestCreation(shownMissing)">{{
          t("knowledge.requestCreation")
        }}</UiButton>
      </article>
      <KnowledgePageReader
        v-else-if="openPage"
        ref="reader"
        :projects="projects"
        :position="index + 1"
        :total="ordered.length"
        :has-previous="hasPrevious"
        :has-next="hasNext"
        :editing="editorOpen"
        :backable="!wide"
        @edit="editorOpen = true"
        @previous="step(-1)"
        @next="step(1)"
        @back="backToList"
      />
      <UiSkeleton v-else-if="shownId && pagesLoading" variant="text" :count="6" />
      <UiEmptyState v-else :icon="PhArticle" :title="refusal || t('knowledge.chooseARecord')" />
    </template>

    <template v-if="openPage" #side>
      <RecordFacts :facts="knowledgePageFacts(openPage, projectName(openPage.projectId))" placement="beside" />
      <nav v-if="openPage.sections.length > 0" class="pages__contents" :aria-label="t('knowledge.pageContents')">
        <p>{{ t("knowledge.pageContents") }}</p>
        <button
          v-for="(section, position) in openPage.sections"
          :key="`${position}-${section.heading}`"
          type="button"
          @click="reader?.openAt(position)"
        >
          {{ section.heading }}
        </button>
      </nav>
      <RecordFacts
        :facts="knowledgePageUpkeepFacts(openPage, (shownVersionId ? shownVersion?.question : openPage.question) ?? '')"
        placement="beside"
      />
    </template>
  </Workbench>

  <KnowledgePageEditorDialog :open="editorOpen" :page="openPage" @close="editorOpen = false" />
  <KnowledgePageRequestDialog
    :open="requestDialogOpen"
    :projects="projects"
    :default-project-id="projectId"
    @close="requestDialogOpen = false"
  />
</template>

<style scoped>
.pages__filters {
  display: grid;
}

/* The one filter of this list takes the whole column, past the cap a row of filters needs. */
.pages__filters > .ui-select {
  max-width: 100%;
}

.pages__handoff {
  padding: var(--space-2);
}

.pages__group {
  padding: var(--space-3) var(--space-2) var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}

.pages__rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

.pages__state,
.pages__contents p {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.pages__missing {
  display: grid;
  justify-items: start;
  gap: var(--space-3);
}

.pages__missing h2 {
  font-size: var(--text-xl);
  font-weight: 600;
}

.pages__contents {
  display: grid;
  margin-bottom: var(--space-4);
}

@container workbench-reader (max-width: 899.98px) {
  .pages__contents {
    display: none;
  }
}

.pages__contents button {
  width: 100%;
  margin-left: calc(-1 * var(--space-2));
  /* One line makes 32px; a heading of two lines keeps the same room above and below. */
  padding: calc((32px - 1lh) / 2) var(--space-2);
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
</style>

<style scoped src="./knowledge-rows.css"></style>
