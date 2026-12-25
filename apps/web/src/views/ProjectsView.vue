<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import { PhDownloadSimple, PhFolder, PhPlus } from "@phosphor-icons/vue";
import type { ProjectListRecord, ProjectRecord } from "@work-intelligence/core";
import PageHeader from "../components/layout/PageHeader.vue";
import PageToolbar from "../components/layout/PageToolbar.vue";
import DeleteProjectDialog from "../components/domain/DeleteProjectDialog.vue";
import ProjectDetail from "../components/domain/ProjectDetail.vue";
import ProjectGitSourceDialog from "../components/domain/ProjectGitSourceDialog.vue";
import ProjectRepositoryDialog from "../components/domain/ProjectRepositoryDialog.vue";
import BackupSection from "../components/domain/BackupSection.vue";
import MetadataBackfillSection from "../components/domain/MetadataBackfillSection.vue";
import ProjectDeletionAuditSection from "../components/domain/ProjectDeletionAuditSection.vue";
import UiBox from "../components/ui/UiBox.vue";
import UiBoxRow from "../components/ui/UiBoxRow.vue";
import UiBoxTitle from "../components/ui/UiBoxTitle.vue";
import UiButton from "../components/ui/UiButton.vue";
import UiEmptyState from "../components/ui/UiEmptyState.vue";
import VirtualList from "../components/VirtualList.vue";
import { stringQuery, useRouteQuery } from "../composables/useRouteQuery";
import { router } from "../router";
import { useHandoffImportStore } from "../stores/handoff-import";
import { useMetadataBackfillStore } from "../stores/metadata-backfill";
import { useProjectDataTransferStore } from "../stores/project-data-transfer";
import { useProjectsStore } from "../stores/projects";
import { manageEntries, projectsTabOf, type ProjectsTab } from "../utils/manage";
import { t } from "../i18n";

/** The reader for the addresses under /projects: the selected project, or one of the data sections. */
const props = defineProps<{ project: ProjectListRecord | null }>();
const emit = defineEmits<{ add: [] }>();

const route = useRoute();
const projectsStore = useProjectsStore();
const {
  projects,
  projectsLoaded,
  projectDeletionAudits,
  projectDeletionAuditsLoading,
  projectDeletionAuditsError,
  trackedProjects,
} = storeToRefs(projectsStore);
const { loadProjectDeletionAudits, setProjectDeletionAuditsActive, deleteProject } = projectsStore;
const metadataBackfillStore = useMetadataBackfillStore();
const { clearImportResult } = useProjectDataTransferStore();
const { projectId: backfillProjectId, requestId: backfillRequestId } = storeToRefs(metadataBackfillStore);
useRouteQuery("project", backfillProjectId, stringQuery());
useRouteQuery("backfillRequest", backfillRequestId, stringQuery());
const handoffImportStore = useHandoffImportStore();
const { handoffImportLoading, handoffImportProjectId } = storeToRefs(handoffImportStore);
const { previewHandoffs } = handoffImportStore;

const deleteTarget = ref<ProjectRecord | null>(null);
const repositoryTarget = ref<ProjectRecord | null>(null);
const gitSourceTargetId = ref<string | null>(null);
const deletingProjectId = ref<string | null>(null);

const tab = computed<ProjectsTab>(() => projectsTabOf(route.params.tab));
const metadataBackfillActive = computed(() => tab.value === "backfill");
const title = computed(() => t(manageEntries.find((entry) => entry.key === tab.value)?.title ?? "nav.projects"));
/** Read from the list by id, so the dialog shows what a save just changed. */
const gitSourceTarget = computed(() => projects.value.find((item) => item.id === gitSourceTargetId.value) ?? null);

async function confirmDelete(project: ProjectRecord, confirmationName: string): Promise<void> {
  deletingProjectId.value = project.id;
  try {
    if (await deleteProject(project, confirmationName)) deleteTarget.value = null;
  } finally {
    deletingProjectId.value = null;
  }
}

// A project that left the list takes its dialog with it; the same id coming back must not reopen it.
watch(gitSourceTarget, (target) => {
  if (!target) gitSourceTargetId.value = null;
});
watch(tab, clearImportResult);
watch(metadataBackfillActive, metadataBackfillStore.setMetadataBackfillActive, { immediate: true });
watch(() => tab.value === "deletion-audit", setProjectDeletionAuditsActive, { immediate: true });

onBeforeUnmount(() => {
  metadataBackfillStore.setMetadataBackfillActive(false);
  setProjectDeletionAuditsActive(false);
});
</script>

<template>
  <template v-if="tab === 'registry'">
    <ProjectDetail
      v-if="props.project"
      :key="props.project.id"
      :project="props.project"
      :deleting="deletingProjectId === props.project.id"
      @git-source="gitSourceTargetId = props.project.id"
      @repository="repositoryTarget = props.project"
      @delete="deleteTarget = props.project"
    />
    <template v-else>
      <PageToolbar>
        <PageHeader :title="t('nav.projects')" :description="t('projects.youDecideWhichProjectsAre')" />
      </PageToolbar>
      <UiEmptyState
        v-if="projectsLoaded && projects.length === 0"
        :icon="PhFolder"
        :title="t('projects.noProjectsYet')"
        :description="t('projects.addYourFirstWorkspaceTo')"
      >
        <template #action
          ><UiButton variant="primary" :icon="PhPlus" @click="emit('add')">{{
            t("common.addProject")
          }}</UiButton></template
        >
      </UiEmptyState>
    </template>
  </template>

  <template v-else>
    <PageToolbar>
      <PageHeader :title="title" />
    </PageToolbar>
    <MetadataBackfillSection v-if="tab === 'backfill'" />
    <BackupSection v-else-if="tab === 'backup'" />
    <ProjectDeletionAuditSection
      v-else-if="tab === 'deletion-audit'"
      :items="projectDeletionAudits"
      :loading="projectDeletionAuditsLoading"
      :error="projectDeletionAuditsError"
      @retry="loadProjectDeletionAudits"
    />
    <section v-else>
      <UiBox>
        <template #header>
          <UiBoxTitle :title="t('projects.importPastHandoffs')" />
        </template>
        <UiEmptyState
          v-if="projectsLoaded && trackedProjects.length === 0"
          compact
          :icon="PhDownloadSimple"
          :title="t('projects.noTrackedProjects')"
          :description="t('projects.onlyTrackedProjectsCanPreview')"
        >
          <template #action
            ><UiButton @click="router.push({ name: 'projects' })">{{
              t("projects.goToProjectList")
            }}</UiButton></template
          >
        </UiEmptyState>
        <VirtualList
          v-else-if="trackedProjects.length > 0"
          :items="trackedProjects"
          :item-key="(item) => item.id"
          :enabled="true"
          fit-viewport
          fit-viewport-to-panel
          fill-available-space
          :estimate-item-height="80"
          :label="t('projects.handoffImportProjectList')"
        >
          <template #default="{ item: project }">
            <UiBoxRow :title="project.name">
              <template #leading><PhFolder :size="18" aria-hidden="true" /></template>
              <template #meta
                ><code>{{ project.rootPath }}</code></template
              >
              <template #trailing>
                <UiButton
                  size="sm"
                  :icon="PhDownloadSimple"
                  :loading="handoffImportLoading && handoffImportProjectId === project.id"
                  @click="previewHandoffs(project)"
                  >{{ t("projects.previewHandoffs") }}</UiButton
                >
              </template>
            </UiBoxRow>
          </template>
        </VirtualList>
      </UiBox>
    </section>
  </template>

  <ProjectGitSourceDialog :project="gitSourceTarget" @close="gitSourceTargetId = null" />
  <ProjectRepositoryDialog :project="repositoryTarget" @close="repositoryTarget = null" />
  <DeleteProjectDialog
    :open="!!deleteTarget"
    :project="deleteTarget"
    :busy="!!deleteTarget && deletingProjectId === deleteTarget.id"
    @close="deleteTarget = null"
    @confirm="confirmDelete"
  />
</template>
