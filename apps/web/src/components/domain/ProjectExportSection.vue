<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { storeToRefs } from "pinia";
import { PhDownloadSimple } from "@phosphor-icons/vue";
import { foldForSearch } from "@work-intelligence/core";
import { useProjectDataTransferStore } from "../../stores/project-data-transfer";
import { useProjectExportStore } from "../../stores/project-export";
import { useProjectsStore } from "../../stores/projects";
import UiBox from "../ui/UiBox.vue";
import UiBoxTitle from "../ui/UiBoxTitle.vue";
import UiButton from "../ui/UiButton.vue";
import UiCheckbox from "../ui/UiCheckbox.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFilterChips from "../ui/UiFilterChips.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSelectionBar from "../ui/UiSelectionBar.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiSpinner from "../ui/UiSpinner.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import VirtualList from "../VirtualList.vue";
import { useFocusRestore } from "../../composables/useFocusRestore";
import { t } from "../../i18n";

const scrollAfter = 7;

const projectExportStore = useProjectExportStore();
const {
  projects,
  projectsLoaded,
  chosenProjects,
  chosenIds,
  allChosen,
  goneCount,
  exportCount,
  sessionCounts,
  countsFailed,
  preview,
  previewFailed,
} = storeToRefs(projectExportStore);
const { setActive, chooseProject, clearChoice, reloadCounts, reloadPreview, exportChosen } = projectExportStore;
const projectsStore = useProjectsStore();
const { projectsFailed } = storeToRefs(projectsStore);
const { transferError, portableExporting, exportedUnreadable } = storeToRefs(useProjectDataTransferStore());
const { boxRef, listRef, restoreFocus } = useFocusRestore({
  rowIdAttribute: "data-project-id",
  actionSelector: ".ui-checkbox",
});

const search = ref("");

const chosen = computed(() => new Set(chosenIds.value));
const matches = computed(() => {
  const term = foldForSearch(search.value.trim());
  return projects.value.filter((project) =>
    foldForSearch(projectsStore.displayName(project.id, project.name)).includes(term),
  );
});
const chips = computed(() =>
  chosenProjects.value.map(({ id, name }) => {
    const label = projectsStore.displayName(id, name);
    return { key: id, label, removeLabel: t("projectExport.removeProject", { name: label }) };
  }),
);
const contents = computed(() => {
  const counts = preview.value?.counts;
  if (!counts) return "";
  return [
    t("projectExport.sessions", { count: counts.sessions }),
    t("projectExport.knowledge", { count: counts.knowledge }),
    t("projectExport.pages", { count: counts.knowledgePages }),
  ].join(t("common.listSeparator"));
});
const linksLeftOut = computed(() => {
  return (preview.value?.linksLeftOut ?? []).map(({ projectId, links }) => ({
    projectId,
    links,
    name: projectsStore.displayName(projectId, projectId),
  }));
});

function sessionsOf(projectId: string): string {
  const count = sessionCounts.value.get(projectId);
  return count === undefined ? "" : t("projectExport.sessions", { count });
}

function clearAll(): void {
  clearChoice();
  void restoreFocus();
}

function removeChip(projectId: string): void {
  chooseProject(projectId, false);
  if (chosenIds.value.length === 0) void restoreFocus(projectId);
}

function addLinked(projectId: string): void {
  chooseProject(projectId, true);
  void restoreFocus(projectId);
}

onMounted(() => setActive(true));
onBeforeUnmount(() => setActive(false));
</script>

<template>
  <UiBox ref="boxRef" class="manage-box" padded data-testid="project-export">
    <template #header>
      <UiBoxTitle
        :icon="PhDownloadSimple"
        :title="t('projectExport.title')"
        :count="projectsLoaded ? projects.length : undefined"
      />
    </template>

    <p class="manage-note">{{ t("projectExport.note") }}</p>

    <UiFlash v-if="!projectsLoaded && projectsFailed" class="project-export__state" tone="danger">
      {{ t("projectExport.projectsFailed") }}
      <template #actions
        ><UiButton size="sm" @click="projectsStore.reloadProjects">{{ t("common.retry") }}</UiButton></template
      >
    </UiFlash>
    <UiSkeleton
      v-else-if="!projectsLoaded"
      class="project-export__state"
      variant="text"
      :label="t('projectExport.loadingProjects')"
    />
    <UiEmptyState v-else-if="projects.length === 0" compact :title="t('projectExport.noProjects')" />
    <template v-else>
      <UiFlash v-if="goneCount > 0" class="project-export__state" tone="attention">{{
        t("projectExport.gone", { count: goneCount })
      }}</UiFlash>
      <UiFlash v-if="countsFailed" class="project-export__state" tone="danger">
        {{ t("projectExport.countsFailed") }}
        <template #actions
          ><UiButton size="sm" @click="reloadCounts">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>

      <div class="project-export__pick">
        <div class="project-export__search">
          <UiTextInput
            v-model="search"
            type="search"
            :placeholder="t('projectExport.search')"
            :label="t('projectExport.search')"
          />
        </div>
        <UiSelectionBar
          v-model="allChosen"
          :label="t('projectExport.selectAllLabel')"
          :select-text="t('projectExport.selectAll')"
          :group-label="t('projectExport.chosenGroup')"
          :summary="t('projectExport.chosen', { count: chosenIds.length, total: projects.length })"
          :count="chosenIds.length"
          :indeterminate="chosenIds.length > 0 && !allChosen"
        >
          <UiButton variant="link" size="sm" @click="clearAll">{{ t("projectExport.clear") }}</UiButton>
        </UiSelectionBar>
        <p v-if="matches.length === 0" class="project-export__no-match" role="status">
          {{ t("projectExport.noMatch") }}
        </p>
        <VirtualList
          v-else
          ref="listRef"
          :items="matches"
          :item-key="(project) => project.id"
          :enabled="matches.length > scrollAfter"
          :estimate-item-height="36"
          max-height="280px"
          :label="t('projectExport.list')"
        >
          <template #default="{ item }">
            <label class="project-export__row" :data-project-id="item.id">
              <UiCheckbox
                :model-value="chosen.has(item.id)"
                :label="projectsStore.displayName(item.id, item.name)"
                @update:model-value="chooseProject(item.id, $event)"
              />
              <span class="project-export__name" :title="projectsStore.displayName(item.id, item.name)">{{
                projectsStore.displayName(item.id, item.name)
              }}</span>
              <span class="project-export__count">{{ sessionsOf(item.id) }}</span>
            </label>
          </template>
        </VirtualList>
      </div>

      <div v-if="chosenIds.length > 0" class="project-export__summary" data-testid="project-export-summary">
        <strong v-if="allChosen">{{ t("projectExport.summaryAll", { count: projects.length }) }}</strong>
        <template v-else>
          <strong>{{ t("projectExport.summary") }}</strong>
          <UiFilterChips
            class="project-export__chips"
            :chips="chips"
            :label="t('projectExport.chosenGroup')"
            @remove="removeChip"
          />
        </template>
        <UiFlash v-if="previewFailed" tone="danger">
          {{ t("projectExport.previewFailed") }}
          <template #actions
            ><UiButton size="sm" @click="reloadPreview">{{ t("common.retry") }}</UiButton></template
          >
        </UiFlash>
        <p v-else-if="!preview" class="project-export__contents">
          <UiSpinner :size="14" :label="t('projectExport.loadingPreview')" />
          <span aria-hidden="true">{{ t("projectExport.loadingPreview") }}</span>
        </p>
        <template v-else>
          <p class="project-export__contents" role="status">{{ contents }}</p>
          <UiFlash v-if="linksLeftOut.length > 0" tone="attention">
            <div class="project-export__links">
              <div v-for="link in linksLeftOut" :key="link.projectId">
                <p>{{ t("projectExport.linksLeftOut", { count: link.links, name: link.name }) }}</p>
                <UiButton variant="link" size="sm" @click="addLinked(link.projectId)">{{
                  t("projectExport.addLinked", { name: link.name })
                }}</UiButton>
              </div>
            </div>
          </UiFlash>
          <UiFlash v-if="preview.editedReports > 0">{{
            t("projectExport.editedReports", { count: preview.editedReports, action: t("projects.exportAllData") })
          }}</UiFlash>
          <UiFlash v-if="preview.unreadableReports" tone="attention">{{
            t("projectExport.unreadableReports", {
              count: preview.unreadableReports,
              action: t("projects.exportAllData"),
            })
          }}</UiFlash>
        </template>
      </div>
    </template>

    <UiFlash v-if="transferError" class="project-export__state" tone="danger">{{ transferError }}</UiFlash>
    <UiFlash v-if="exportedUnreadable > 0" class="project-export__state" tone="attention">{{
      t("projectExport.unreadableCells", { count: exportedUnreadable })
    }}</UiFlash>
    <div class="project-export__footer">
      <span v-if="exportCount === 0" class="project-export__hint">{{ t("projectExport.chooseFirst") }}</span>
      <UiButton
        variant="primary"
        :icon="PhDownloadSimple"
        :loading="portableExporting"
        :disabled="exportCount === 0"
        :disabled-reason="t('projectExport.chooseFirst')"
        @click="exportChosen"
        >{{ exportCount > 0 ? t("projectExport.export", { count: exportCount }) : t("common.export") }}</UiButton
      >
    </div>
  </UiBox>
</template>

<style scoped>
.project-export__state {
  margin: var(--space-3) 0 0;
}

.project-export__pick {
  margin-top: var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
}

.project-export__search {
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border-muted);
}

.project-export__no-match {
  padding: var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.project-export__row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 36px;
  padding: 0 var(--space-3);
  cursor: pointer;
}

.project-export__row:hover {
  background: var(--bg-muted);
}

.project-export__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-export__count {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  white-space: nowrap;
}

.project-export__summary {
  display: grid;
  gap: var(--space-2);
  margin-top: var(--space-4);
}

.project-export__summary .ui-flash {
  margin: 0;
}

.project-export__chips {
  max-height: 10rem;
  padding: 0;
  border: 0;
  overflow-y: auto;
}

.project-export__contents {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.project-export__links {
  display: grid;
  gap: var(--space-2);
  max-height: 15rem;
  overflow-y: auto;
}

.project-export__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-3);
  margin-top: var(--space-4);
}

.project-export__hint {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
