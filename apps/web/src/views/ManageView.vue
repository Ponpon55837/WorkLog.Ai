<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { useRoute } from "vue-router";
import { storeToRefs } from "pinia";
import { PhPlus } from "@phosphor-icons/vue";
import Workbench from "../components/layout/Workbench.vue";
import ReaderBackButton from "../components/layout/ReaderBackButton.vue";
import PageHeader from "../components/layout/PageHeader.vue";
import PageToolbar from "../components/layout/PageToolbar.vue";
import AddProjectDialog from "../components/domain/AddProjectDialog.vue";
import DeletionNotice from "../components/domain/DeletionNotice.vue";
import ManageList from "../components/domain/ManageList.vue";
import ReaderFullButton from "../components/layout/ReaderFullButton.vue";
import UiFlash from "../components/ui/UiFlash.vue";
import UiIconButton from "../components/ui/UiIconButton.vue";
import ProjectsView from "./ProjectsView.vue";
import SystemStatusView from "./SystemStatusView.vue";
import UsageView from "./UsageView.vue";
import { manageRouteNames } from "../components/layout/navigation";
import { useMediaQuery } from "../composables/useMediaQuery";
import { watchKeyHints } from "../composables/useShellKeys";
import { router } from "../router";
import { useProjectsStore } from "../stores/projects";
import { manageEntries, projectsTabOf, systemSectionOf, type ManageSection, type SystemSection } from "../utils/manage";
import { inAddedOrder } from "../utils/project-order";
import UiStepButtons from "../components/ui/UiStepButtons.vue";
import { t } from "../i18n";

const route = useRoute();
const wide = useMediaQuery("(min-width: 768px)");
const projectsStore = useProjectsStore();
const { projects: trackedOrder, projectsLoaded } = storeToRefs(projectsStore);

const reader = useTemplateRef<HTMLElement>("reader");
const addOpen = ref(false);
const policyDismissed = ref(readDismissed());
const selectedProjectId = ref("");
/** On a narrow screen the list and a project share the address, so the choice has to be remembered. */
const projectOpened = ref(false);
// The page stays on screen while it fades out, so it only follows addresses that are its own.
const routeName = ref(String(route.name));
const section = ref<ManageSection>(sectionOf());

const projects = computed(() => inAddedOrder(trackedOrder.value));
const selectedProject = computed(
  () => projects.value.find((project) => project.id === selectedProjectId.value) ?? null,
);
const reading = computed(() => section.value !== "registry" || (projectOpened.value && selectedProject.value !== null));
const sectionTitle = computed(() => {
  const entry = manageEntries.find((item) => item.key === section.value);
  return entry ? t(entry.title) : t("nav.projects");
});

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem("wi.projects.policyDismissed") === "1";
  } catch {
    return false;
  }
}

function dismissPolicy(): void {
  policyDismissed.value = true;
  try {
    window.localStorage.setItem("wi.projects.policyDismissed", "1");
  } catch {
    // Storage may be unavailable (private mode); the flash simply returns next visit.
  }
}

function sectionOf(): ManageSection {
  if (route.name === "usage") return "usage";
  return route.name === "system-status" ? systemSectionOf(route.query) : projectsTabOf(route.params.tab);
}

function pickProject(projectId: string): void {
  selectedProjectId.value = projectId;
  projectOpened.value = true;
  if (section.value !== "registry") void router.push({ name: "projects" });
}

/** Takes the keyboard past the list to the reader. */
function skipToReader(): void {
  reader.value?.closest<HTMLElement>(".workbench__main")?.focus();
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

/** The item `delta` places away in the list, if there is one. */
function neighbour(delta: number): string | undefined {
  const keys = itemKeys();
  return keys[keys.indexOf(currentKey()) + delta];
}

function open(key: string): void {
  if (key.startsWith("project:")) pickProject(key.slice("project:".length));
  else void router.push(manageEntries.find((entry) => entry.key === key)!.to);
}

function step(delta: number): void {
  const next = neighbour(delta);
  if (next) open(next);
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

function isListKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return false;
  // An open Session owns these keys.
  if (route.query.session || document.body.classList.contains("modal-open")) return false;
  const target = event.target;
  return !(target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']"));
}

/** J and K open the next and previous item of the list; Escape goes back from the reader to its item. */
function onKeydown(event: KeyboardEvent): void {
  if (!isListKey(event)) return;
  const key = event.key.toLowerCase();
  if (key === "j" || key === "k") {
    const next = neighbour(key === "j" ? 1 : -1);
    if (!next) return;
    event.preventDefault();
    open(next);
    void focusItem(next);
    return;
  }
  if (event.key !== "Escape") return;
  const inReader = event.target instanceof Node && readerColumn()?.contains(event.target);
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
// However the item was chosen (address, keys, a link elsewhere), the list shows it. Only a change of item moves the
// list, so reading the same projects again leaves the scroll place alone.
watch(
  [currentKey, projectsLoaded, wide],
  async () => {
    await nextTick();
    itemElement(currentKey())?.scrollIntoView({ block: "nearest" });
  },
  { immediate: true, flush: "post" },
);
watch(section, async () => {
  await nextTick();
  readerColumn()?.scrollTo({ top: 0 });
});

watchKeyHints(() => ["step", "read", "back"]);

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <Workbench :reading="reading" :reader-label="sectionTitle" fullable>
    <template #head>
      <button v-if="wide" type="button" class="manage__skip" @click="skipToReader">
        {{ t("layout.skipToContent") }}
      </button>
      <PageHeader v-if="!wide" :title="t('nav.manage')" />
      <h2 v-else class="manage__title">{{ t("nav.manage") }}</h2>
      <UiFlash v-if="!policyDismissed" class="manage__policy" tone="accent" dismissible @dismiss="dismissPolicy">
        {{ t("manage.policy") }}
      </UiFlash>
      <div class="manage__projects">
        <h3>{{ t("nav.projects") }}</h3>
        <UiIconButton :icon="PhPlus" class="manage__add" :label="t('common.addProject')" @click="addOpen = true" />
      </div>
    </template>
    <DeletionNotice v-if="!wide && !reading" />
    <ManageList
      :projects="projects"
      :projects-loaded="projectsLoaded"
      :section="section"
      :selected-project-id="selectedProjectId"
      @pick="pickProject"
    />
    <template #reader>
      <div ref="reader" class="manage__pane">
        <PageToolbar data-reader-bar>
          <ReaderBackButton v-if="!wide" size="sm" :label="t('manage.list')" @click="backToList" />
          <span class="manage__spacer" />
          <span class="manage__steps">
            <UiStepButtons
              :previous-label="t('manage.previousItem')"
              :next-label="t('manage.nextItem')"
              :has-previous="Boolean(neighbour(-1))"
              :has-next="Boolean(neighbour(1))"
              @previous="step(-1)"
              @next="step(1)"
            />
            <ReaderFullButton />
          </span>
        </PageToolbar>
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
/* Shown only when the keyboard reaches it. */
.manage__skip {
  position: absolute;
  z-index: 8;
  top: var(--space-2);
  left: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--fg);
  clip-path: inset(50%);
  white-space: nowrap;
}

.manage__skip:focus-visible {
  clip-path: none;
}

.manage__title {
  display: flex;
  align-items: center;
  min-height: var(--control-height);
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.3;
}

/* One plain line above the list, as approved: no box around it. */
.manage__policy {
  align-items: center;
  gap: var(--space-2);
  margin: var(--space-2) 0 0;
  border: 0;
  padding: 0;
  background: none;
  color: var(--fg-muted);
}

.manage__policy :deep(.ui-flash__close) {
  justify-content: center;
  align-items: center;
  width: var(--control-height);
  height: var(--control-height);
  padding: 0;
}

.manage__policy :deep(.ui-flash__icon) {
  display: none;
}

.manage__projects {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  margin: calc(var(--space-2) + var(--space-3)) 0 calc(-1 * var(--space-1));
}

.manage__projects h3 {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}

.manage__add {
  margin-left: auto;
}

.manage__steps {
  display: flex;
  gap: var(--space-1);
}

.manage__spacer {
  flex: 1;
}

/* The toolbar starts where it sticks: without this it rides the reader's top padding for the first pixels. */
.manage__pane {
  margin-top: calc(-1 * var(--space-4));
}

/* For the frame after a resize the reader can be a sliver; nothing under the toolbar may widen the page. The
   toolbar itself reaches past this column to the reader's edge, so it stays outside the clip. */
.manage__pane > :deep(:not(.page-toolbar)) {
  overflow-x: clip;
}

/* The page toolbar sits on the reader's own surface and states its height to sticky headers below it. */
.manage__pane :deep(.page-toolbar) {
  margin-bottom: var(--space-3);
  background: var(--bg-surface);
}
</style>
