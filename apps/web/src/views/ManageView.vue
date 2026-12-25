<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { useRoute } from "vue-router";
import { storeToRefs } from "pinia";
import { PhArrowLeft, PhPlus } from "@phosphor-icons/vue";
import Workbench from "../components/layout/Workbench.vue";
import PageHeader from "../components/layout/PageHeader.vue";
import AddProjectDialog from "../components/domain/AddProjectDialog.vue";
import DeletionNotice from "../components/domain/DeletionNotice.vue";
import ManageList from "../components/domain/ManageList.vue";
import UiCounter from "../components/ui/UiCounter.vue";
import UiIconButton from "../components/ui/UiIconButton.vue";
import ProjectsView from "./ProjectsView.vue";
import SystemStatusView from "./SystemStatusView.vue";
import UsageView from "./UsageView.vue";
import { manageRouteNames } from "../components/layout/navigation";
import { useMediaQuery } from "../composables/useMediaQuery";
import { router } from "../router";
import { useProjectsStore } from "../stores/projects";
import { manageEntries, projectsTabOf, systemSectionOf, type ManageSection, type SystemSection } from "../utils/manage";
import { t } from "../i18n";

const route = useRoute();
const wide = useMediaQuery("(min-width: 768px)");
const projectsStore = useProjectsStore();
const { projects, projectsLoaded, trackedProjects } = storeToRefs(projectsStore);

const reader = useTemplateRef<HTMLElement>("reader");
const addOpen = ref(false);
const selectedProjectId = ref("");
/** On a narrow screen the list and a project share the address, so the choice has to be remembered. */
const projectOpened = ref(false);
// The page stays on screen while it fades out, so it only follows addresses that are its own.
const routeName = ref(String(route.name));
const section = ref<ManageSection>(sectionOf());

const selectedProject = computed(
  () => projects.value.find((project) => project.id === selectedProjectId.value) ?? null,
);
const reading = computed(() => section.value !== "registry" || (projectOpened.value && selectedProject.value !== null));
const sectionTitle = computed(() => {
  const entry = manageEntries.find((item) => item.key === section.value);
  return entry ? t(entry.title) : t("nav.projects");
});

function sectionOf(): ManageSection {
  if (route.name === "usage") return "usage";
  return route.name === "system-status" ? systemSectionOf(route.query) : projectsTabOf(route.params.tab);
}

function pickProject(projectId: string): void {
  selectedProjectId.value = projectId;
  projectOpened.value = true;
  if (section.value !== "registry") void router.push({ name: "projects" });
}

/** The reader's own column: it takes the focus itself, around the pane. */
function readerColumn(): HTMLElement | null {
  return reader.value?.closest<HTMLElement>(".workbench__reader") ?? null;
}

function itemKeys(): string[] {
  return [...projects.value.map((project) => `project:${project.id}`), ...manageEntries.map((entry) => entry.key)];
}

function currentKey(): string {
  return section.value === "registry" ? `project:${selectedProjectId.value}` : section.value;
}

function itemElement(key: string): HTMLElement | null {
  const item = document.querySelector<HTMLElement>(`[data-manage-item="${CSS.escape(key)}"]`);
  return item?.matches("a") ? item : (item?.querySelector("button") ?? null);
}

async function focusItem(key: string): Promise<void> {
  await nextTick();
  itemElement(key)?.focus();
}

/** Leaves the reader on a narrow screen and puts the focus back on the item it came from. */
async function backToList(): Promise<void> {
  const from = currentKey();
  projectOpened.value = false;
  // The list is only on screen again once the address has followed.
  if (section.value !== "registry") await router.push({ name: "projects" });
  await focusItem(from);
}

/** J and K open the next and previous item of the list; Escape goes back from the reader to its item. */
function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
  // An open Session owns these keys.
  if (route.query.session || document.body.classList.contains("modal-open")) return;
  const target = event.target;
  if (target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']")) return;
  const key = event.key.toLowerCase();
  if (key === "j" || key === "k") {
    const keys = itemKeys();
    const next = keys[keys.indexOf(currentKey()) + (key === "j" ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    if (next.startsWith("project:")) pickProject(next.slice("project:".length));
    else void router.push(manageEntries.find((entry) => entry.key === next)!.to);
    void focusItem(next);
    return;
  }
  if (event.key !== "Escape") return;
  const inReader = target instanceof Node && readerColumn()?.contains(target);
  if (wide.value && !inReader) return;
  if (!wide.value && !reading.value) return;
  event.preventDefault();
  void (wide.value ? focusItem(currentKey()) : backToList());
}

watch(
  () => route.fullPath,
  () => {
    if (!manageRouteNames.includes(String(route.name))) return;
    routeName.value = String(route.name);
    section.value = sectionOf();
  },
);
// A project is pinned as soon as one can be shown, so a reordered list does not swap the reader.
watch(
  [projects, wide, section],
  () => {
    if (wide.value && !selectedProject.value) selectedProjectId.value = projects.value[0]?.id ?? "";
  },
  { immediate: true },
);
watch(section, async () => {
  await nextTick();
  readerColumn()?.scrollTo({ top: 0 });
});

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <Workbench :reading="reading" :reader-label="sectionTitle">
    <template #head>
      <PageHeader v-if="!wide" :title="t('nav.manage')" />
      <h2 v-else class="manage__title">{{ t("nav.manage") }}</h2>
      <div class="manage__projects">
        <h3>{{ t("common.project") }}</h3>
        <UiCounter v-if="projectsLoaded" :count="projects.length" />
        <span v-if="projectsLoaded" class="manage__tracked">{{
          t("projects.tracked", { length: trackedProjects.length })
        }}</span>
        <UiIconButton :icon="PhPlus" class="manage__add" :label="t('common.addProject')" @click="addOpen = true" />
      </div>
    </template>
    <DeletionNotice v-if="!wide && !reading" />
    <ManageList
      :projects="projects"
      :projects-loaded="projectsLoaded"
      :tracked-count="trackedProjects.length"
      :section="section"
      :selected-project-id="selectedProjectId"
      @pick="pickProject"
    />
    <template #reader>
      <div ref="reader" class="manage__pane">
        <UiIconButton
          v-if="!wide"
          :icon="PhArrowLeft"
          :label="t('manage.backToList')"
          class="manage__back"
          @click="backToList"
        />
        <DeletionNotice v-if="wide || reading" />
        <UsageView v-if="routeName === 'usage'" />
        <SystemStatusView v-else-if="routeName === 'system-status'" :section="section as SystemSection" />
        <ProjectsView v-else :project="selectedProject" @add="addOpen = true" />
      </div>
    </template>
  </Workbench>
  <AddProjectDialog v-model:open="addOpen" />
</template>

<style scoped>
.manage__title {
  font-size: var(--text-xl);
  font-weight: 600;
}

.manage__projects {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.manage__projects h3 {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 600;
}

.manage__tracked {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.manage__add {
  margin-left: auto;
}

.manage__back {
  margin-bottom: var(--space-2);
}

/* The page toolbar sits on the reader's own surface and states its height to sticky box headers below it. */
.manage__pane :deep(.page-toolbar) {
  background: var(--bg-surface);
}

.manage__pane :deep(.page-header) {
  flex: 1 1 100%;
  /* Without it the one-line description sets the width and pushes the actions out of the column. */
  min-width: 0;
  margin-bottom: 0;
}
</style>
