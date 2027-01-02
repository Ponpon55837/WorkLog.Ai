import { useQueryCache } from "@pinia/colada";
import { defineStore, storeToRefs } from "pinia";
import { computed, ref, watch } from "vue";
import { ApiError } from "../api/client";
import { useApi } from "../composables/useApi";
import { useRowSelection } from "../composables/useRowSelection";
import { useQuery } from "../composables/useStoreQuery";
import { readStored, writeStored } from "../utils/browser-storage";
import { inNameOrder } from "../utils/project-order";
import { useProjectDataTransferStore } from "./project-data-transfer";
import { useProjectsStore } from "./projects";
import { queryKeys } from "./query-keys";

const CHOICE_KEY = "work-intelligence:export-projects";

function readChoice(): string[] {
  try {
    const stored: unknown = JSON.parse(readStored(CHOICE_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Which projects the JSON export takes. Every number shown is the API's answer for exactly the chosen set. */
export const useProjectExportStore = defineStore("project-export", () => {
  const queryCache = useQueryCache();
  const projectsStore = useProjectsStore();
  const { projects: listedProjects, projectsLoaded } = storeToRefs(projectsStore);
  const transferStore = useProjectDataTransferStore();
  const { transferError, portableExporting, exportedUnreadable } = storeToRefs(transferStore);

  const active = ref(false);
  /** Chosen projects that were deleted since; kept until the next change, so the page can say why they left. */
  const goneCount = ref(0);
  const sentCount = ref(0);

  const projects = computed(() => inNameOrder(listedProjects.value));
  const projectIds = computed(() => projects.value.map((project) => project.id));
  const selection = useRowSelection(() => projectIds.value);
  selection.selectedIds.value = readChoice();

  const chosenProjects = computed(() => {
    const ticked = new Set(selection.selectedIds.value);
    return projects.value.filter((project) => ticked.has(project.id));
  });
  // Sorted, so the same set is the same question whatever order it was ticked in.
  const chosenIds = computed(() => chosenProjects.value.map((project) => project.id).sort());
  const allChosen = computed({
    get: () => selection.allSelected.value,
    set: (chosen: boolean) => {
      forgetNotices();
      selection.allSelected.value = chosen;
    },
  });
  const exportCount = computed(() => (portableExporting.value ? sentCount.value : chosenIds.value.length));

  const countsQuery = useQuery({
    key: queryKeys.projects.exportCounts,
    enabled: active,
    query: ({ signal }) => useApi().client.listProjectExportCounts(signal),
  });
  // One entry per set, so a late answer for an earlier choice never lands on the current one.
  const previewQuery = useQuery({
    key: () => [...queryKeys.projects.exportPreview, chosenIds.value],
    enabled: () => active.value && chosenIds.value.length > 0,
    query: ({ signal }) => useApi().client.previewProjectExport({ projectIds: chosenIds.value }, signal),
  });

  const sessionCounts = computed(
    () => new Map((countsQuery.data.value ?? []).map((counts) => [counts.projectId, counts.sessions])),
  );
  const countsFailed = computed(() => countsQuery.error.value !== null);
  const previewFailed = computed(() => previewQuery.error.value !== null);
  const preview = computed(() => (previewFailed.value ? undefined : previewQuery.data.value));

  function setActive(value: boolean): void {
    active.value = value;
  }

  function forgetNotices(): void {
    goneCount.value = 0;
    transferError.value = "";
    exportedUnreadable.value = 0;
  }

  function chooseProject(projectId: string, chosen: boolean): void {
    forgetNotices();
    selection.selectItem(projectId, chosen);
  }

  function clearChoice(): void {
    forgetNotices();
    selection.clearSelection();
  }

  function reloadCounts(): void {
    void countsQuery.refetch();
  }

  function reloadPreview(): void {
    void previewQuery.refetch();
  }

  async function exportChosen(): Promise<void> {
    const sent = chosenIds.value;
    if (sent.length === 0 || portableExporting.value) return;
    goneCount.value = 0;
    sentCount.value = sent.length;
    await transferStore.exportProjectData({ projectIds: sent });
  }

  watch(selection.selectedIds, (ids) => writeStored(CHOICE_KEY, JSON.stringify(ids)));

  watch(
    [projectsLoaded, projectIds],
    () => {
      if (!projectsLoaded.value) return;
      const listed = new Set(projectIds.value);
      const gone = selection.selectedIds.value.filter((id) => !listed.has(id));
      if (gone.length === 0) return;
      goneCount.value += gone.length;
      selection.dropFromSelection(gone);
    },
    { immediate: true },
  );

  // The API knows of a deletion before the list here does.
  watch(previewQuery.error, (error) => {
    if (!(error instanceof ApiError) || error.code !== "project_not_found") return;
    void queryCache.invalidateQueries({ key: queryKeys.projects.list, exact: true }).catch(() => undefined);
  });

  return {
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
    setActive,
    chooseProject,
    clearChoice,
    reloadCounts,
    reloadPreview,
    exportChosen,
  };
});
