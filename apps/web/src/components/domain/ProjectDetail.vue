<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from "vue";
import { RouterLink } from "vue-router";
import { storeToRefs } from "pinia";
import { PhArrowRight, PhDotsThreeVertical, PhFolder, PhPencilSimple, PhProhibit } from "@phosphor-icons/vue";
import type { ProjectListRecord, ProjectStatus } from "@work-intelligence/core";
import ManagePage from "../layout/ManagePage.vue";
import UiButton from "../ui/UiButton.vue";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSegmentedControl from "../ui/UiSegmentedControl.vue";
import { useProjectsStore } from "../../stores/projects";
import { formatDate, formatDayTime } from "../../utils/format";
import { projectGitFollowText, projectGitSourceText } from "../../utils/session-git";
import { t } from "../../i18n";

/** One project: whether it is recorded, how it is set up, and the actions on it. */
const props = defineProps<{ project: ProjectListRecord; deleting: boolean }>();
const emit = defineEmits<{ gitSource: []; repository: []; delete: [] }>();

const projectsStore = useProjectsStore();
const { projectCounts, projectCountsFailed, projectGapCount } = storeToRefs(projectsStore);
const { updateProjectStatus, updateProjectLocation } = projectsStore;

const shownName = computed(() => projectsStore.displayName(props.project.id, props.project.name));

/** Ignoring is rarer than the three a project moves between, so it is in the menu beside its name. */
const statusOptions: { value: ProjectStatus; label: string }[] = [
  { value: "tracked", label: t("manage.recordOn") },
  { value: "paused", label: t("manage.recordPaused") },
  { value: "unregistered", label: t("manage.recordUnregistered") },
];
const menuItems = [{ value: "ignore" as const, label: t("manage.ignoreProject"), icon: PhProhibit }];
const statusSentences: Record<ProjectStatus, string> = {
  tracked: t("manage.recordOnHint"),
  paused: t("manage.recordPausedHint"),
  unregistered: t("manage.recordUnregisteredHint"),
  ignored: t("manage.recordIgnoredHint"),
};

const gitSourceText = computed(() => {
  const source = props.project.gitSource;
  if (source.state === undefined || (source.state === "own" && !source.followWorktrees)) return "";
  const text = projectGitSourceText(source);
  return source.followWorktrees ? `${text} · ${projectGitFollowText(source)}` : text;
});

/** None after a failed read: what an earlier one answered may have changed since. */
const counts = computed(() => (projectCountsFailed.value ? undefined : projectCounts.value.get(props.project.id)));
/** The button below the deletion's words would move when the numbers make them longer. */
const countsPending = computed(() => !counts.value && !projectCountsFailed.value);
/** A deletion takes the voided ones too, which no list shows. */
const deletionText = computed(() => {
  if (projectCountsFailed.value) return t("manage.deleteThisProjectUnknownHint");
  if (!counts.value) return t("manage.deleteThisProjectHint");
  const { sessions: n, voidedSessions: voided } = counts.value;
  return voided
    ? t("manage.deleteThisProjectVoidedHint", { n, voided })
    : t("manage.deleteThisProjectCountHint", { n });
});

// The choice shows the saved status, so a change that is turned down or cancelled leaves it where it was.
const status = computed({
  get: () => props.project.status,
  set: (value) => void updateProjectStatus(props.project, value),
});

watch(
  () => props.project.id,
  (id) => (projectsStore.countedProjectId = id),
  { immediate: true },
);
onBeforeUnmount(() => (projectsStore.countedProjectId = ""));
</script>

<template>
  <ManagePage class="project-detail" :title="shownName" :kicker="t('common.project')" data-testid="project-detail">
    <template v-if="project.status !== 'ignored'" #tools>
      <UiActionMenu
        :label="t('manage.projectActions', { name: shownName })"
        :items="menuItems"
        :icon="PhDotsThreeVertical"
        icon-only
        align="end"
        @select="status = 'ignored'"
      />
    </template>
    <p class="project-detail__path">
      <code>{{ project.rootPath }}</code>
    </p>

    <UiFlash v-if="project.folderStatus === 'missing'" tone="attention">
      {{ t("projects.folderNotOnThisComputer") }}
      <p class="project-detail__muted">{{ t("projects.folderNotOnThisComputerHint") }}</p>
      <template #actions>
        <UiButton
          size="sm"
          :icon="PhFolder"
          :label="t('projects.relocate', { name: shownName })"
          @click="updateProjectLocation(project)"
          >{{ t("projects.relocateAction") }}</UiButton
        >
      </template>
    </UiFlash>
    <UiFlash v-else-if="project.folderStatus === 'unavailable'" tone="attention">
      {{ t("projects.cannotCheckTheFolder") }}
    </UiFlash>

    <section class="manage-section">
      <h2>{{ t("manage.recording") }}</h2>
      <UiSegmentedControl
        v-model="status"
        :options="statusOptions"
        :label="t('projects.updateTheTrackingStatusOf', { name: shownName })"
      />
      <p class="project-detail__sentence">{{ statusSentences[project.status] }}</p>
    </section>

    <section class="manage-section">
      <h2>{{ t("manage.settings") }}</h2>
      <div class="project-detail__row">
        <div class="project-detail__copy">
          <span>{{ t("manage.gitSource") }}</span>
          <span
            v-if="gitSourceText"
            :class="['project-detail__sub', { 'project-detail__git--invalid': project.gitSource.state === 'invalid' }]"
            data-testid="project-git-source"
            >{{ gitSourceText }}</span
          >
          <code v-else class="project-detail__sub">{{ project.rootPath }}</code>
        </div>
        <UiIconButton
          :icon="PhPencilSimple"
          :label="t('projects.setGitSourceLabel', { name: shownName })"
          :data-git-source="project.id"
          @click="emit('gitSource')"
        />
      </div>
      <div class="project-detail__row">
        <div class="project-detail__copy">
          <span>{{ t("manage.repositoryUrl") }}</span>
          <span v-if="project.repositoryUrl" class="project-detail__sub"
            ><a
              class="project-detail__repository"
              :href="project.repositoryUrl"
              target="_blank"
              rel="noopener noreferrer"
              >{{ project.repositoryUrl }}</a
            ></span
          >
          <span v-else class="project-detail__sub">{{ t("manage.repositoryUrlUnset") }}</span>
        </div>
        <UiIconButton
          :icon="PhPencilSimple"
          :label="t('projects.setRepositoryUrlLabel', { name: shownName })"
          @click="emit('repository')"
        />
      </div>
      <div class="project-detail__row" data-testid="project-work">
        <div class="project-detail__copy">
          <span v-if="counts">{{ t("manage.workCount", { n: counts.sessions - counts.voidedSessions }) }}</span>
          <span v-else-if="projectCountsFailed">{{ t("manage.workCountUnknown") }}</span>
          <span v-if="project.lastIngestedAt" class="project-detail__sub"
            >{{ t("manage.lastStored") }}
            <time :title="formatDate(project.lastIngestedAt)">{{ formatDayTime(project.lastIngestedAt) }}</time></span
          >
        </div>
        <UiButton v-if="project.status === 'tracked'" :to="{ name: 'sessions', query: { project: project.id } }">{{
          t("manage.seeWork")
        }}</UiButton>
        <span v-else class="project-detail__sub">{{ t("manage.workShownOnceRecorded") }}</span>
      </div>
    </section>

    <section class="manage-section">
      <h2>{{ t("manage.dataGroup") }}</h2>
      <RouterLink
        class="project-detail__row project-detail__link"
        :to="{ name: 'projects', params: { tab: 'backfill' }, query: { project: project.id } }"
      >
        <span class="project-detail__copy">
          <span>{{ t("projects.metadataBackfill") }}</span>
          <span v-if="projectGapCount !== undefined" class="project-detail__sub">{{
            projectGapCount ? t("manage.gapCount", { n: projectGapCount }) : t("manage.noGaps")
          }}</span>
        </span>
        <PhArrowRight :size="18" aria-hidden="true" />
      </RouterLink>
      <RouterLink
        class="project-detail__row project-detail__link"
        :to="{ name: 'projects', params: { tab: 'backup' } }"
      >
        {{ t("manage.backupAndExport") }}
        <PhArrowRight :size="18" aria-hidden="true" />
      </RouterLink>
    </section>

    <section class="manage-section project-detail__danger" :data-held="countsPending">
      <h2>{{ t("manage.deleteThisProject") }}</h2>
      <p class="project-detail__sentence">{{ deletionText }}</p>
      <UiButton
        variant="danger"
        size="lg"
        :aria-label="t('projects.permanentlyDelete', { name: shownName })"
        :disabled="deleting"
        @click="emit('delete')"
        >{{ t("manage.permanentDeleteAction") }}</UiButton
      >
    </section>
  </ManagePage>
</template>

<style scoped>
/* The path on a line of its own, so two typefaces never share a line box and the height is the declared one. */
.project-detail__path {
  display: flex;
  margin: var(--space-3) 0 0;
  color: var(--fg-muted);
  overflow-wrap: anywhere;
}

.project-detail__sentence {
  margin: var(--space-2) 0 0;
  color: var(--fg-muted);
  font-size: var(--text-lg);
  line-height: 1.8;
}

.project-detail__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-1) var(--space-3);
  min-height: 56px;
  padding: var(--space-2) 0;
}

.project-detail__copy {
  display: grid;
  flex: 1;
  justify-items: start;
  min-width: 0;
}

/* Words beside it go to a line of their own where both do not fit, instead of squeezing it. */
.project-detail__copy:has(+ .project-detail__sub) {
  flex-basis: auto;
}

.project-detail__sub {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.project-detail__git--invalid {
  color: var(--attention);
}

.project-detail__repository {
  color: var(--accent);
  font-weight: 500;
  text-decoration: underline;
  text-decoration-color: var(--accent-border);
  text-underline-offset: var(--space-1);
}

.project-detail__link {
  color: var(--fg);
}

/* The arrow stands under the pencils above it, which are centred in their buttons. */
.project-detail__link svg {
  margin-right: 7px;
  color: var(--fg-muted);
}

/* Set well apart from what is safe to press. */
.manage-page .manage-section.project-detail__danger {
  margin-top: var(--space-16);
  padding-top: var(--space-6);
  border-top: 1px solid var(--border);
}

.project-detail__danger p {
  margin: 0 0 var(--space-6);
}
</style>
