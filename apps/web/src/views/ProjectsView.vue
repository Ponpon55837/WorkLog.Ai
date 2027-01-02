<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import { PhDownloadSimple, PhFolder, PhPlus } from "@phosphor-icons/vue";
import type { ProjectListRecord, ProjectRecord } from "@work-intelligence/core";
import ManagePage from "../components/layout/ManagePage.vue";
import DeleteProjectDialog from "../components/domain/DeleteProjectDialog.vue";
import ProjectDetail from "../components/domain/ProjectDetail.vue";
import ProjectGitSourceDialog from "../components/domain/ProjectGitSourceDialog.vue";
import ProjectRepositoryDialog from "../components/domain/ProjectRepositoryDialog.vue";
import BackupSection from "../components/domain/BackupSection.vue";
import MetadataBackfillSection from "../components/domain/MetadataBackfillSection.vue";
import ProjectDeletionAuditSection from "../components/domain/ProjectDeletionAuditSection.vue";
import UiButton from "../components/ui/UiButton.vue";
import UiEmptyState from "../components/ui/UiEmptyState.vue";
import UiSelect from "../components/ui/UiSelect.vue";
import UiStack from "../components/ui/UiStack.vue";
import { stringQuery, useRouteQuery } from "../composables/useRouteQuery";
import { router } from "../router";
import { useHandoffImportStore } from "../stores/handoff-import";
import { useMetadataBackfillStore } from "../stores/metadata-backfill";
import { useProjectDataTransferStore } from "../stores/project-data-transfer";
import { useProjectsStore } from "../stores/projects";
import { projectsTabOf, type ProjectsTab } from "../utils/manage";
import { nothingListed } from "../utils/nothing-listed";
import { t } from "../i18n";

/** The reader for the addresses under /projects: the selected project, or one of the data sections. */
const props = defineProps<{ project: ProjectListRecord | null }>();
const emit = defineEmits<{ add: [] }>();

const route = useRoute();
const projectsStore = useProjectsStore();
const {
  projects,
  projectsLoaded,
  projectsFailed,
  projectDeletionAudits,
  projectDeletionAuditsLoaded,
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
const importChoice = ref("");

const tab = computed<ProjectsTab>(() => projectsTabOf(route.params.tab));
const metadataBackfillActive = computed(() => tab.value === "backfill");
/** Read from the list by id, so the dialog shows what a save just changed. */
const gitSourceTarget = computed(() => projects.value.find((item) => item.id === gitSourceTargetId.value) ?? null);
const importProjects = computed(() => trackedProjects.value.map(({ id, name }) => ({ value: id, label: name })));
/** The chosen project, or the first one while none is chosen or the chosen one has left the list. */
const importProject = computed(
  () => trackedProjects.value.find((item) => item.id === importChoice.value) ?? trackedProjects.value[0],
);
const importProjectId = computed({
  get: () => importProject.value?.id ?? "",
  set: (id: string) => (importChoice.value = id),
});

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
    <ManagePage v-else :title="t('nav.projects')" :lead="t('projects.youDecideWhichProjectsAre')">
      <UiEmptyState
        v-if="nothingListed({ rows: projects.length, read: projectsLoaded, error: projectsFailed })"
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
    </ManagePage>
  </template>

  <ManagePage v-else-if="tab === 'backfill'" :title="t('projects.metadataBackfill')" :lead="t('manage.backfillLead')">
    <MetadataBackfillSection class="manage-section" />
  </ManagePage>
  <BackupSection v-else-if="tab === 'backup'" />
  <ManagePage
    v-else-if="tab === 'deletion-audit'"
    :title="t('projects.deletionHistory')"
    :lead="t('projects.keepsOnlyTheTimeProject')"
  >
    <ProjectDeletionAuditSection
      class="manage-section"
      :items="projectDeletionAudits"
      :loaded="projectDeletionAuditsLoaded"
      :loading="projectDeletionAuditsLoading"
      :error="projectDeletionAuditsError"
      @retry="loadProjectDeletionAudits"
    />
  </ManagePage>
  <ManagePage v-else :title="t('projects.handoffImport')" :lead="t('manage.importLead')">
    <section class="manage-section">
      <UiEmptyState
        v-if="nothingListed({ rows: trackedProjects.length, read: projectsLoaded, error: projectsFailed })"
        compact
        :icon="PhDownloadSimple"
        :title="t('projects.noTrackedProjects')"
        :description="t('projects.onlyTrackedProjectsCanPreview')"
      >
        <template #action
          ><UiButton @click="router.push({ name: 'projects' })">{{ t("projects.goToProjectList") }}</UiButton></template
        >
      </UiEmptyState>
      <UiStack v-else-if="importProject">
        <UiSelect
          v-model="importProjectId"
          :options="importProjects"
          :label="t('common.project')"
          :icon="PhFolder"
          size="md"
        />
        <code class="manage-note">{{ importProject.rootPath }}</code>
        <div>
          <UiButton
            variant="primary"
            :loading="handoffImportLoading && handoffImportProjectId === importProject.id"
            @click="previewHandoffs(importProject)"
            >{{ t("projects.previewHandoffs") }}</UiButton
          >
        </div>
      </UiStack>
    </section>
  </ManagePage>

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
