import { useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type {
  DashboardSummary,
  DeleteProjectResult,
  ProjectListRecord,
  ProjectRecord,
  ProjectStatus,
} from "@work-intelligence/core";
import type { ProjectGitSourceChange } from "../api/projects";
import { ApiError } from "../api/transport";
import { errorMessage, undeterminedReportsNote, withRewriteNote } from "../utils/format";
import { statusLabels } from "../utils/labels";
import { useApi } from "../composables/useApi";
import { confirmAction } from "../composables/useConfirm";
import { useToast } from "../composables/useToast";
import { useQuery } from "../composables/useStoreQuery";
import { useWrite } from "./api-write";
import { placeAnswer } from "./cached-records";
import { queryAnswer } from "./query-answer";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";
import { projectDisplayNames } from "../utils/project-names";

type ProjectInput = { name: string; rootPath: string };
type ProjectDeletionNotice = { projectName: string } & Pick<
  DeleteProjectResult,
  "backupFileName" | "fileRewritten" | "keptByRestore" | "undeterminedReports"
>;
type TrackedProjectLookup =
  { outcome: "tracked"; project: ProjectRecord } | { outcome: "not_tracked" } | { outcome: "unchecked" };

const PROJECT_LIST = { key: queryKeys.projects.list, exact: true };

const emptyDashboard: DashboardSummary = {
  trackedProjects: 0,
  activeProjects: 0,
  finalizedSessions: 0,
  recentSessions: [],
};

export const useProjectsStore = defineStore("projects", () => {
  const queryCache = useQueryCache();
  const dashboardEnabled = ref(false);
  const projectsEnabled = ref(false);
  const deletionAuditsEnabled = ref(false);
  /** Kept until dismissed or the next deletion, so leaving the page does not lose it. */
  const deletionNotice = ref<ProjectDeletionNotice | null>(null);

  const dashboardQuery = useQuery({
    key: queryKeys.dashboard.summary,
    enabled: dashboardEnabled,
    query: ({ signal }) => useApi().client.getDashboard(signal),
  });
  const projectsQuery = useQuery({
    key: queryKeys.projects.list,
    enabled: projectsEnabled,
    query: ({ signal }) => useApi().client.listProjects(signal),
  });
  const projects = computed(() => projectsQuery.data.value ?? []);
  const displayNames = computed(() => projectDisplayNames(projects.value));
  /** The name a project is chosen by; `fallback` for one the list does not hold. */
  function displayName(id: string, fallback: string): string {
    return displayNames.value.get(id) ?? fallback;
  }
  /** The project whose own page is open: its records are counted while it is. */
  const countedProjectId = ref("");
  /** Whether the export page is open, which shows the same counts. */
  const exportCountsShown = ref(false);
  const projectCountsQuery = useQuery({
    key: queryKeys.projects.exportCounts,
    enabled: () => countedProjectId.value !== "" || exportCountsShown.value,
    query: ({ signal }) => useApi().client.listProjectExportCounts(signal),
  });
  const projectCounts = computed(
    () => new Map((projectCountsQuery.data.value ?? []).map((counts) => [counts.projectId, counts])),
  );
  const projectCountsFailed = computed(() => projectCountsQuery.error.value !== null);
  const countedProject = computed(() =>
    projects.value.find((project) => project.id === countedProjectId.value && project.status === "tracked"),
  );
  const projectGapsQuery = useQuery({
    key: () => [...queryKeys.sessions.list, "gaps", countedProjectId.value],
    enabled: () => countedProject.value !== undefined,
    query: ({ signal }) => useApi().client.previewMetadataBackfill(1, signal, countedProject.value?.rootPath),
  });
  /** How many of its Sessions miss their changed files or their verification. */
  const projectGapCount = computed(() => {
    const preview = projectGapsQuery.data.value;
    return preview?.outcome === "backfill_preview" ? preview.totals.needsBackfill : undefined;
  });
  /** The project somebody is asked to delete: what the deletion would keep is read while they are. */
  const deletionImpactProjectId = ref("");
  const deletionImpactQuery = useQuery({
    key: () => [...queryKeys.projects.deletionImpact, deletionImpactProjectId.value],
    enabled: () => deletionImpactProjectId.value !== "",
    query: ({ signal }) => useApi().client.getProjectDeletionImpact(deletionImpactProjectId.value, signal),
  });
  const deletionImpactNote = computed(() => {
    if (deletionImpactQuery.error.value) return t("projects.undeterminedReportsFailed");
    const impact = deletionImpactQuery.data.value;
    return impact?.outcome === "project_deletion_impact" ? undeterminedReportsNote(impact.undeterminedReports) : "";
  });
  const projectDeletionAuditsQuery = useQuery({
    key: queryKeys.projects.deletionAudits,
    enabled: deletionAuditsEnabled,
    query: ({ signal }) => useApi().client.listProjectDeletionAudits(signal),
  });

  const dashboard = computed(() => dashboardQuery.data.value ?? emptyDashboard);
  const dashboardLoaded = computed(() => dashboardQuery.data.value !== undefined);
  const projectsLoaded = computed(() => projectsQuery.data.value !== undefined);
  const projectsFailed = computed(() => projectsQuery.error.value !== null);
  const initialDataReady = computed(() => dashboardLoaded.value && projectsLoaded.value);
  const initialDataFailed = computed(() => Boolean(dashboardQuery.error.value || projectsQuery.error.value));
  const trackedProjects = computed(() => projects.value.filter((project) => project.status === "tracked"));
  const recentSessions = computed(() => dashboard.value.recentSessions);
  const projectDeletionAudits = computed(() => projectDeletionAuditsQuery.data.value ?? []);
  const projectDeletionAuditsLoaded = computed(() => projectDeletionAuditsQuery.data.value !== undefined);
  const projectDeletionAuditsLoading = computed(() => projectDeletionAuditsQuery.isLoading.value);
  const projectDeletionAuditsError = computed(() =>
    projectDeletionAuditsQuery.error.value
      ? errorMessage(projectDeletionAuditsQuery.error.value, t("projects.couldNotLoadDeletionHistorySentence"))
      : null,
  );

  /** The answer lacks list-only fields, which stay as last read; a field it leaves out was cleared. */
  function placeProject(updated: ProjectRecord): void {
    placeAnswer<ProjectListRecord[]>(queryCache, PROJECT_LIST, (list) =>
      list.map((item) =>
        item.id === updated.id ? { folderStatus: item.folderStatus, gitSource: item.gitSource, ...updated } : item,
      ),
    );
  }

  const addProjectMutation = useWrite("createProject", {
    send: (write, input: ProjectInput) => write(input),
    background: true,
  });
  const updateProjectStatusMutation = useWrite("updateProject", {
    send: (write, { projectId, status }: { projectId: string; status: ProjectStatus }) => write(projectId, { status }),
    place: placeProject,
    background: true,
  });
  const updateProjectRepositoryMutation = useWrite("updateProject", {
    send: (
      write,
      {
        projectId,
        ...change
      }: { projectId: string; repositoryUrl: string | null; expectedRepositoryUrl: string | null },
    ) => write(projectId, change),
    place: placeProject,
    background: true,
  });
  // Not laid over the row: what is known about the old folder would be shown for the new one.
  const updateProjectLocationMutation = useWrite("updateProjectLocation", {
    send: (
      write,
      { projectId, ...location }: { projectId: string; rootPath: string; confirmedTrackedScope: boolean },
    ) => write(projectId, location),
    background: true,
  });
  const updateProjectGitSourceMutation = useWrite("updateProjectGitSource", {
    send: (write, { projectId, change }: { projectId: string; change: ProjectGitSourceChange }) =>
      write(projectId, change),
    place: placeProject,
    background: true,
  });
  const deleteProjectMutation = useWrite("deleteProject", {
    send: (write, { projectId, confirmationName }: { projectId: string; confirmationName: string }) =>
      write(projectId, confirmationName),
    place: (_result, { projectId }) =>
      placeAnswer<ProjectListRecord[]>(queryCache, PROJECT_LIST, (list) => list.filter(({ id }) => id !== projectId)),
    background: true,
  });

  const addingProject = computed(() => addProjectMutation.isLoading.value);

  async function loadDashboard(): Promise<void> {
    dashboardEnabled.value = true;
    await queryAnswer(queryCache, dashboardQuery, queryKeys.dashboard.summary);
  }

  /**
   * The project list as the server has it now; a network or server failure throws instead of reading as "no projects",
   * and only a cancel that nothing replaced (the app closing) answers `undefined`.
   */
  async function loadProjects(): Promise<ProjectRecord[] | undefined> {
    projectsEnabled.value = true;
    return await queryAnswer(queryCache, projectsQuery, queryKeys.projects.list);
  }

  /** Asks for the list again; a failure stays on `projectsFailed`. */
  function reloadProjects(): void {
    void loadProjects().catch(() => undefined);
  }

  /**
   * A project an address names, tracked: the cached list can predate a project added or tracked since, so only the
   * server's current list may say it is not; a list that could not load is `unchecked`, not `not_tracked`.
   */
  async function findTrackedProject(projectId: string | undefined): Promise<TrackedProjectLookup> {
    const find = (list: readonly ProjectRecord[]) =>
      list.find((item) => item.id === projectId && item.status === "tracked");
    if (!projectId) return { outcome: "not_tracked" };
    let project = find(projects.value);
    if (!project) {
      let current: ProjectRecord[] | undefined;
      try {
        current = await loadProjects();
      } catch {
        return { outcome: "unchecked" };
      }
      if (!current) return { outcome: "unchecked" };
      project = find(current);
    }
    return project ? { outcome: "tracked", project } : { outcome: "not_tracked" };
  }

  function reloadProjectCounts(): void {
    void projectCountsQuery.refetch();
  }

  async function loadProjectDeletionAudits(): Promise<void> {
    deletionAuditsEnabled.value = true;
    const result = await projectDeletionAuditsQuery.refetch();
    if (result.status !== "success") deletionAuditsEnabled.value = false;
  }

  function setProjectDeletionAuditsActive(active: boolean): void {
    deletionAuditsEnabled.value = active;
  }

  async function pickProjectFolder(): Promise<{ path: string; name: string } | null> {
    const { showToast } = useToast();
    try {
      const result = await useApi().client.pickFolder();
      if (result.outcome === "folder_picked") {
        return { path: result.path, name: result.name };
      }
      if (result.outcome === "folder_pick_busy") {
        showToast(t("projects.aFolderPickerIsAlready"));
      } else if (result.outcome === "folder_pick_unavailable") {
        showToast(t("projects.thisComputerCannotOpenA"), "danger");
      }
    } catch (error) {
      showToast(errorMessage(error, t("projects.couldNotOpenTheFolder")), "danger");
    }
    return null;
  }

  async function addProject(input: ProjectInput): Promise<boolean> {
    const { showToast } = useToast();
    if (!input.name.trim() || !input.rootPath.trim()) {
      showToast(t("projects.enterAProjectNameAnd"), "danger");
      return false;
    }

    try {
      const { name, status } = await addProjectMutation.mutateAsync(input);
      // A project starts out unregistered, so any other status is one the folder already had.
      if (status === "unregistered") showToast(t("projects.theProjectWasAddedTo"), "success");
      else showToast(t("projects.projectAlreadyAdded", { name, status: statusLabels[status] }));
      return true;
    } catch (error) {
      showToast(errorMessage(error, t("projects.couldNotAddTheProject")), "danger");
      return false;
    }
  }

  async function updateProjectStatus(project: ProjectRecord, status: ProjectStatus): Promise<void> {
    const { showToast } = useToast();
    if (status === project.status) {
      return;
    }
    // Enabling tracking widens what Agents may read, so it is the one status change that needs consent.
    if (
      status === "tracked" &&
      !(await confirmAction({
        title: t("projects.switchToTracked", { name: displayName(project.id, project.name) }),
        message: t("projects.onceTrackedTheAgentCan"),
        confirmLabel: t("projects.startTracking"),
      }))
    ) {
      return;
    }
    try {
      const updated = await updateProjectStatusMutation.mutateAsync({ projectId: project.id, status });
      showToast(
        t("projects.projectStatusChanged", { name: updated.name, value: statusLabels[updated.status] }),
        "success",
      );
    } catch (error) {
      showToast(errorMessage(error, t("projects.couldNotUpdateTheProject")), "danger");
    }
  }

  /**
   * Answers `null` when saved, otherwise why not, for the dialog to show while it stays open. `shown` is the URL it
   * showed; one stored since goes to `onChanged` and nothing is written.
   */
  async function updateProjectRepository(
    project: ProjectRecord,
    repositoryUrl: string,
    shown: string | null,
    onChanged: (current: string | null) => void,
  ): Promise<string | null> {
    const { showToast } = useToast();
    const asked = repositoryUrl.trim() || null;
    try {
      await updateProjectRepositoryMutation.mutateAsync({
        projectId: project.id,
        repositoryUrl: asked,
        expectedRepositoryUrl: shown,
      });
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "project_repository_url_changed")
        return errorMessage(error, t("projects.couldNotUpdateTheRepository"));
      const { repositoryUrl: current } = error.details as { repositoryUrl: string | null };
      // The one asked for is stored: by a save whose answer was lost, or by somebody else.
      if (current !== asked) {
        onChanged(current);
        return current
          ? t("projects.repositoryUrlChangedTo", { url: current })
          : t("projects.repositoryUrlRemovedSince");
      }
    }
    showToast(
      asked
        ? t("projects.setTheRepositoryUrlOf", { name: project.name })
        : t("projects.removedTheRepositoryUrlOf", { name: project.name }),
      "success",
    );
    return null;
  }

  async function updateProjectLocation(project: ProjectRecord): Promise<void> {
    const { showToast } = useToast();
    const selected = await pickProjectFolder();
    if (!selected) return;

    const confirmedTrackedScope =
      project.status === "tracked" &&
      (await confirmAction({
        title: t("projects.relocateConfirm", { name: displayName(project.id, project.name) }),
        message: t("projects.thisProjectIsBeingTracked"),
        confirmLabel: t("projects.confirmNewLocation"),
      }));
    if (project.status === "tracked" && !confirmedTrackedScope) return;

    try {
      const updated = await updateProjectLocationMutation.mutateAsync({
        projectId: project.id,
        rootPath: selected.path,
        confirmedTrackedScope,
      });
      showToast(t("projects.locationOfUpdated", { name: updated.name }), "success");
    } catch (error) {
      showToast(errorMessage(error, t("projects.couldNotRelocateTheProject")), "danger");
    }
  }

  /** Answers `null` when saved, otherwise why not, for the dialog to show while it stays open. */
  async function updateProjectGitSource(
    project: ProjectRecord,
    change: ProjectGitSourceChange,
  ): Promise<string | null> {
    const { showToast } = useToast();
    try {
      await updateProjectGitSourceMutation.mutateAsync({ projectId: project.id, change });
      showToast(t("projects.gitSourceUpdated", { name: project.name }), "success");
      return null;
    } catch (error) {
      return errorMessage(error, t("projects.couldNotUpdateTheGitSource"));
    }
  }

  function dismissDeletionNotice(): void {
    deletionNotice.value = null;
  }

  async function deleteProject(
    project: ProjectRecord,
    confirmationName: string,
  ): Promise<ProjectDeletionNotice | null> {
    const { showToast } = useToast();
    deletionNotice.value = null;
    // Read before the deletion, which takes the project out of the list its name is told apart in.
    const projectName = displayName(project.id, project.name);
    try {
      const result = await deleteProjectMutation.mutateAsync({ projectId: project.id, confirmationName });
      const { backupFileName, fileRewritten, keptByRestore, undeterminedReports } = result;
      const message = t("projects.projectPermanentlyDeletedPreDeletion", { backupFileName });
      showToast(withRewriteNote(message, fileRewritten), "success", undefined, { persist: !fileRewritten });
      deletionNotice.value = { projectName, backupFileName, fileRewritten, keptByRestore, undeterminedReports };
      return deletionNotice.value;
    } catch (error) {
      showToast(errorMessage(error, t("projects.theDeletionDidNotFinish")), "danger");
      return null;
    }
  }

  return {
    countedProjectId,
    exportCountsShown,
    projectCounts,
    projectCountsFailed,
    projectGapCount,
    dashboard,
    projects,
    displayName,
    dashboardLoaded,
    projectsLoaded,
    projectsFailed,
    initialDataReady,
    initialDataFailed,
    trackedProjects,
    recentSessions,
    projectDeletionAudits,
    projectDeletionAuditsLoaded,
    projectDeletionAuditsLoading,
    projectDeletionAuditsError,
    addingProject,
    loadDashboard,
    loadProjects,
    reloadProjects,
    reloadProjectCounts,
    findTrackedProject,
    loadProjectDeletionAudits,
    setProjectDeletionAuditsActive,
    pickProjectFolder,
    addProject,
    updateProjectStatus,
    updateProjectRepository,
    updateProjectLocation,
    updateProjectGitSource,
    deleteProject,
    deletionImpactProjectId,
    deletionImpactNote,
    deletionNotice,
    dismissDeletionNotice,
  };
});
