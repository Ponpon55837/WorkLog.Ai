<script setup lang="ts">
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { PhPlus, PhWarning } from "@phosphor-icons/vue";
import type { ProjectListRecord } from "@work-intelligence/core";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiGroupLabel from "../ui/UiGroupLabel.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import { formatDate, formatDayTime } from "../../utils/format";
import { manageEntries, type ManageSection } from "../../utils/manage";
import { trackingStatus } from "../../utils/status";
import { t } from "../../i18n";

/** The list shared by the management pages: the projects, then the data and system sections. */
const props = defineProps<{
  projects: readonly ProjectListRecord[];
  projectsLoaded: boolean;
  section: ManageSection;
  selectedProjectId: string;
}>();
const emit = defineEmits<{ pick: [projectId: string]; add: [] }>();

const policyDismissed = ref(readDismissed());
/** The project row the keyboard was last on; the list is one tab stop, at that row. */
const focusedProjectId = ref("");
const tabStopId = computed(() => {
  const ids = props.projects.map((project) => project.id);
  return [focusedProjectId.value, props.selectedProjectId].find((id) => ids.includes(id)) ?? ids[0];
});
const groups = computed(() =>
  (["data", "system"] as const).map((group) => ({
    group,
    label: group === "data" ? t("manage.dataGroup") : t("manage.systemGroup"),
    entries: manageEntries.filter((entry) => entry.group === group),
  })),
);

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem("wi.projects.policyDismissed") === "1";
  } catch {
    return false;
  }
}

/** Up and down move between the project rows. */
function moveRow(event: KeyboardEvent): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const list = event.currentTarget as HTMLElement;
  const buttons = [...list.querySelectorAll<HTMLButtonElement>("button")];
  const next = buttons[buttons.indexOf(event.target as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : -1)];
  event.preventDefault();
  next?.focus();
}

function dismissPolicy(): void {
  policyDismissed.value = true;
  try {
    window.localStorage.setItem("wi.projects.policyDismissed", "1");
  } catch {
    // Storage may be unavailable (private mode); the flash simply returns next visit.
  }
}
</script>

<template>
  <nav class="manage-list" :aria-label="t('manage.listLabel')">
    <UiFlash v-if="!policyDismissed" class="manage-list__policy" tone="accent" dismissible @dismiss="dismissPolicy">
      {{ t("manage.policy") }}
    </UiFlash>
    <div class="manage-list__projects">
      <h3>{{ t("common.project") }}</h3>
      <UiIconButton :icon="PhPlus" class="manage-list__add" :label="t('common.addProject')" @click="emit('add')" />
    </div>
    <ul v-if="projects.length > 0" class="manage-list__rows" :aria-label="t('projects.projectList')" @keydown="moveRow">
      <li v-for="project in projects" :key="project.id">
        <UiBoxRow
          clickable
          :title="project.name"
          :selected="section === 'registry' && project.id === selectedProjectId"
          :data-manage-item="`project:${project.id}`"
          data-testid="project-row"
          :button-tabindex="project.id === tabStopId ? 0 : -1"
          @focusin="focusedProjectId = project.id"
          @select="emit('pick', project.id)"
        >
          <template #leading
            ><PhWarning
              v-if="project.folderStatus === 'missing'"
              :size="18"
              class="manage-list__warning"
              aria-hidden="true" /><component
              :is="trackingStatus[project.status].icon"
              v-else
              :size="18"
              aria-hidden="true"
          /></template>
          <template #meta>
            <template v-if="project.folderStatus === 'missing'">{{ t("projects.folderNotOnThisComputer") }}</template>
            <template v-else-if="project.folderStatus === 'unavailable'">{{
              t("projects.cannotCheckTheFolder")
            }}</template>
            <template v-else-if="project.lastIngestedAt"
              >{{ t("projects.lastWritten") }}
              <time :title="formatDate(project.lastIngestedAt)">{{
                formatDayTime(project.lastIngestedAt)
              }}</time></template
            >
          </template>
          <template #trailing
            ><span class="manage-list__state">{{ trackingStatus[project.status].label }}</span></template
          >
        </UiBoxRow>
      </li>
    </ul>
    <p v-else-if="projectsLoaded" class="manage-list__note">{{ t("projects.noProjectsYet") }}</p>
    <template v-for="group in groups" :key="group.group">
      <UiGroupLabel>{{ group.label }}</UiGroupLabel>
      <ul class="manage-list__rows">
        <li v-for="entry in group.entries" :key="entry.key">
          <RouterLink
            :to="entry.to"
            :class="['manage-list__link', { 'is-selected': section === entry.key }]"
            :aria-current="section === entry.key ? 'page' : undefined"
            :data-manage-item="entry.key"
            :data-testid="`manage-${entry.key}`"
          >
            <component :is="entry.icon" :size="18" class="manage-list__icon" aria-hidden="true" />
            <span class="manage-list__copy">
              <span class="manage-list__title">{{ t(entry.title) }}</span>
              <span class="manage-list__sub">{{ t(entry.sub) }}</span>
            </span>
          </RouterLink>
        </li>
      </ul>
    </template>
  </nav>
</template>

<style scoped>
/* One plain line above the list, as approved: no box around it. */
.manage-list__policy {
  border: 0;
  background: none;
  color: var(--fg-muted);
}

.manage-list__policy :deep(.ui-flash__icon) {
  display: none;
}

.manage-list__projects {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0 var(--space-4);
}

.manage-list__projects h3 {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 600;
}

.manage-list__add {
  margin-left: auto;
}

.manage-list__warning {
  color: var(--attention);
}

.manage-list__rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

.manage-list__rows :deep(.ui-box-row) {
  border-top: 0;
  border-radius: var(--radius);
}

.manage-list__rows :deep(.ui-box-row__trailing) {
  flex: none;
}

.manage-list__note {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* The chosen row is one filled, rounded block, and groups are not ruled off. */
.manage-list__rows :deep(.ui-box-row.is-selected) {
  box-shadow: none;
}

.manage-list :deep(.ui-group-label) {
  border-top: 0;
}

.manage-list__state {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.manage-list__link {
  display: flex;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius);
  color: var(--fg);
}

.manage-list__link:hover {
  background: color-mix(in srgb, var(--bg-muted) 55%, var(--bg-canvas));
  text-decoration: none;
}

.manage-list__link.is-selected {
  background: var(--accent-soft);
}

.manage-list__icon {
  flex: none;
  margin-top: 2px;
  color: var(--fg-muted);
}

.manage-list__copy {
  display: grid;
  min-width: 0;
}

.manage-list__title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-weight: 500;
}

.manage-list__sub {
  overflow: hidden;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
