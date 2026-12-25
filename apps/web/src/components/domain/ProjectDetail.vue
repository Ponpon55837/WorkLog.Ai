<script setup lang="ts">
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { PhArchive, PhFolder, PhGitBranch, PhGitCommit, PhScan, PhTrash } from "@phosphor-icons/vue";
import type { ProjectListRecord, ProjectStatus } from "@work-intelligence/core";
import PageHeader from "../layout/PageHeader.vue";
import PageToolbar from "../layout/PageToolbar.vue";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSelect from "../ui/UiSelect.vue";
import StatusLabel from "./StatusLabel.vue";
import { useProjectsStore } from "../../stores/projects";
import { formatDate, formatRelative } from "../../utils/format";
import { statusDescriptions, statusLabels } from "../../utils/labels";
import { projectGitFollowText, projectGitSourceText } from "../../utils/session-git";
import { trackingStatus } from "../../utils/status";
import { t } from "../../i18n";

/** One project: whether it is recorded, how it is set up, and the actions on it. */
const props = defineProps<{ project: ProjectListRecord; deleting: boolean }>();
const emit = defineEmits<{ gitSource: []; repository: []; delete: [] }>();

const { updateProjectStatus, updateProjectLocation } = useProjectsStore();

/** Bumped after every status change so a cancelled confirm re-renders the select to the saved value. */
const statusRevision = ref(0);

const statusOptions = (Object.keys(statusLabels) as ProjectStatus[]).map((status) => ({
  value: status,
  label: statusLabels[status],
}));
const gitSourceText = computed(() => {
  const source = props.project.gitSource;
  if (source.state === undefined || (source.state === "own" && !source.followWorktrees)) return "";
  const text = projectGitSourceText(source);
  return source.followWorktrees ? `${text} · ${projectGitFollowText(source)}` : text;
});

async function changeStatus(status: ProjectStatus): Promise<void> {
  await updateProjectStatus(props.project, status);
  statusRevision.value += 1;
}
</script>

<template>
  <article class="project-detail" data-testid="project-detail">
    <PageToolbar>
      <PageHeader :title="project.name" :description="t('projects.youDecideWhichProjectsAre')" />
    </PageToolbar>
    <p class="project-detail__path">
      <code>{{ project.rootPath }}</code>
    </p>

    <UiFlash v-if="project.folderStatus === 'missing'" tone="attention">
      {{ t("projects.folderNotOnThisComputer") }}
      <template #actions>
        <UiButton
          size="sm"
          :icon="PhFolder"
          :label="t('projects.relocate', { name: project.name })"
          @click="updateProjectLocation(project)"
          >{{ t("projects.relocateAction") }}</UiButton
        >
      </template>
    </UiFlash>
    <UiFlash v-else-if="project.folderStatus === 'unavailable'" tone="attention">
      {{ t("projects.cannotCheckTheFolder") }}
    </UiFlash>

    <section class="project-detail__section">
      <h2>{{ t("manage.recording") }}</h2>
      <div class="project-detail__row">
        <StatusLabel :status="trackingStatus[project.status]" />
        <UiSelect
          :key="`${project.id}-${project.status}-${statusRevision}`"
          :model-value="project.status"
          :options="statusOptions"
          size="sm"
          :label="t('projects.updateTheTrackingStatusOf', { name: project.name })"
          @update:model-value="changeStatus"
        />
      </div>
      <p class="project-detail__muted">
        {{ statusDescriptions[project.status] }}
        <template v-if="project.lastIngestedAt"
          >{{ t("projects.lastWritten") }}
          <time :title="formatDate(project.lastIngestedAt)">{{
            formatRelative(project.lastIngestedAt)
          }}</time></template
        >
      </p>
    </section>

    <section class="project-detail__section">
      <h2>{{ t("manage.settings") }}</h2>
      <div class="project-detail__row">
        <div class="project-detail__copy">
          <strong>{{ t("manage.gitSource") }}</strong>
          <span
            v-if="gitSourceText"
            :class="[
              'project-detail__muted',
              { 'project-detail__git--invalid': project.gitSource.state === 'invalid' },
            ]"
            data-testid="project-git-source"
            >{{ gitSourceText }}</span
          >
        </div>
        <UiIconButton
          :icon="PhGitBranch"
          :label="t('projects.setGitSourceLabel', { name: project.name })"
          :data-git-source="project.id"
          @click="emit('gitSource')"
        />
      </div>
      <div class="project-detail__row">
        <div class="project-detail__copy">
          <strong>{{ t("manage.repositoryUrl") }}</strong>
          <a
            v-if="project.repositoryUrl"
            class="project-detail__repository"
            :href="project.repositoryUrl"
            target="_blank"
            rel="noopener noreferrer"
            >{{ project.repositoryUrl }}</a
          >
        </div>
        <UiIconButton
          :icon="PhGitCommit"
          :label="t('projects.setRepositoryUrlLabel', { name: project.name })"
          @click="emit('repository')"
        />
      </div>
    </section>

    <section class="project-detail__section">
      <h2>{{ t("manage.dataGroup") }}</h2>
      <p class="project-detail__links">
        <RouterLink :to="{ name: 'projects', params: { tab: 'backfill' }, query: { project: project.id } }">
          <PhScan :size="16" aria-hidden="true" /> {{ t("projects.metadataBackfill") }}
        </RouterLink>
        <RouterLink :to="{ name: 'projects', params: { tab: 'backup' } }">
          <PhArchive :size="16" aria-hidden="true" /> {{ t("projects.dataBackup") }}
        </RouterLink>
      </p>
    </section>

    <section class="project-detail__section">
      <h2>{{ t("manage.dangerZone") }}</h2>
      <UiButton
        variant="danger"
        :icon="PhTrash"
        :aria-label="t('projects.permanentlyDelete', { name: project.name })"
        :disabled="deleting"
        @click="emit('delete')"
        >{{ t("manage.permanentDeleteAction") }}</UiButton
      >
    </section>
  </article>
</template>

<style scoped>
.project-detail {
  max-width: 45rem;
}

.project-detail__path {
  margin: 0 0 var(--space-3);
  color: var(--fg-muted);
  overflow-wrap: anywhere;
}

.project-detail__section {
  padding: var(--space-4) 0;
  border-top: 1px solid var(--border-muted);
}

.project-detail__section h2 {
  margin-bottom: var(--space-3);
  font-size: var(--text-md);
  font-weight: 600;
}

.project-detail__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-3);
  min-height: 40px;
}

.project-detail__copy {
  display: grid;
  flex: 1;
  min-width: 0;
}

.project-detail__muted {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.project-detail__git--invalid {
  color: var(--attention);
}

.project-detail__repository {
  overflow-wrap: anywhere;
  text-decoration: underline;
}

.project-detail__links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
  margin: 0;
}

.project-detail__links a {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}
</style>
