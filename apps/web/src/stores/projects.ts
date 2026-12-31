import { useMutation, useQueryCache, type EntryKey } from "@pinia/colada";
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
import { errorMessage, withRewriteNote } from "../utils/format";
import { statusLabels } from "../utils/labels";
import { useApi } from "../composables/useApi";
import { confirmAction } from "../composables/useConfirm";
import { useToast } from "../composables/useToast";
import { useQuery } from "../composables/useStoreQuery";
import { placeAnswer } from "./cached-records";
import { queryAnswer } from "./query-answer";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

type ProjectInput = { name: string; rootPath: string };
type ProjectDeletionNotice = { projectName: string } & Pick<
  DeleteProjectResult,
  "backupFileName" | "fileRewritten" | "keptByRestore"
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
  /** The project whose own page is open: its recorded work is counted while it is. */
  const countedProjectId = ref("");
  // Under the Session list prefix, so whatever adds or removes a Session counts again.
  const projectSessionsQuery = useQuery({
    key: () => [...queryKeys.sessions.list, "count", countedProjectId.value],
    enabled: () => countedProjectId.value !== "",
    query: ({ signal }) => useApi().client.listSessions({ projectId: countedProjectId.value, pageSize: 1 }, signal),
  });
  const projectSessionCount = computed(() => projectSessionsQuery.data.value?.pageInfo.total);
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
  const projectDeletionAuditsLoading = computed(() => projectDeletionAuditsQuery.isLoading.value);
  const projectDeletionAuditsError = computed(() =>
    projectDeletionAuditsQuery.error.value
      ? errorMessage(projectDeletionAuditsQuery.error.value, t("projects.couldNotLoadDeletionHistorySentence"))
      : null,
  );

  /**
   * A write is saved once the server answered it, so nothing waits for these reads; one that fails belongs to the views
   * that show it.
   */
  function reloadAfterSave(...filters: { key: EntryKey; exact?: boolean }[]): void {
    void Promise.allSettled(filters.map((filter) => queryCache.invalidateQueries(filter)));
  }

  /** The answer lacks list-only fields, which stay as last read; a field it leaves out was cleared. */
  function placeProject(updated: ProjectRecord): void {
    placeAnswer<ProjectListRecord[]>(queryCache, PROJECT_LIST, (list) =>
      list.map((item) =>
        item.id === updated.id ? { folderStatus: item.folderStatus, gitSource: item.gitSource, ...updated } : item,
      ),
    );
  }

  const addProjectMutation = useMutation({
    mutation: (input: ProjectInput) => useApi().client.createProject(input),
    onSuccess: () => {
      reloadAfterSave({ key: queryKeys.attention.list }, PROJECT_LIST, {
        key: queryKeys.dashboard.summary,
        exact: true,
      });
    },
  });
  const updateProjectStatusMutation = useMutation({
    mutation: ({ projectId, status }: { projectId: string; status: ProjectStatus }) =>
      useApi().client.updateProject(projectId, { status }),
    onSuccess: (updated) => {
      placeProject(updated);
      reloadAfterSave(
        { key: queryKeys.attention.list },
        PROJECT_LIST,
        { key: queryKeys.dashboard.summary, exact: true },
        { key: queryKeys.dashboard.overview, exact: true },
        { key: queryKeys.dashboard.activity },
        { key: queryKeys.views.reports },
        { key: queryKeys.outstandingItems.pendingTotal, exact: true },
        { key: queryKeys.outstandingItems.pendingByProject },
        { key: queryKeys.commandPalette.search },
      );
    },
  });
  const updateProjectRepositoryMutation = useMutation({
    mutation: ({
      projectId,
      ...change
    }: {
      projectId: string;
      repositoryUrl: string | null;
      expectedRepositoryUrl: string | null;
    }) => useApi().client.updateProject(projectId, change),
    onSuccess: (updated) => {
      placeProject(updated);
      reloadAfterSave({ key: queryKeys.attention.list }, PROJECT_LIST, { key: queryKeys.sessions.detail });
    },
  });
  const updateProjectLocationMutation = useMutation({
    mutation: ({
      projectId,
      rootPath,
      confirmedTrackedScope,
    }: {
      projectId: string;
      rootPath: string;
      confirmedTrackedScope: boolean;
    }) => useApi().client.updateProjectLocation(projectId, { rootPath, confirmedTrackedScope }),
    onSuccess: () => {
      // Not laid over the row: what is known about the old folder would be shown for the new one.
      reloadAfterSave(
        { key: queryKeys.attention.list },
        PROJECT_LIST,
        { key: queryKeys.dashboard.summary, exact: true },
        { key: queryKeys.dashboard.overview, exact: true },
        { key: queryKeys.projects.handoffImportPreview },
        { key: queryKeys.views.graph },
      );
    },
  });
  const updateProjectGitSourceMutation = useMutation({
    mutation: ({ projectId, change }: { projectId: string; change: ProjectGitSourceChange }) =>
      useApi().client.updateProjectGitSource(projectId, change),
    onSuccess: (updated) => {
      placeProject(updated);
      reloadAfterSave(PROJECT_LIST);
    },
  });
  const deleteProjectMutation = useMutation({
    mutation: ({ projectId, confirmationName }: { projectId: string; confirmationName: string }) =>
      useApi().client.deleteProject(projectId, confirmationName),
    onSuccess: (_result, { projectId }) => {
      placeAnswer<ProjectListRecord[]>(queryCache, PROJECT_LIST, (list) => list.filter(({ id }) => id !== projectId));
      reloadAfterSave(
        { key: queryKeys.attention.list },
        PROJECT_LIST,
        { key: queryKeys.projects.deletionAudits, exact: true },
        { key: queryKeys.projects.backups, exact: true },
        { key: queryKeys.dashboard.summary, exact: true },
        { key: queryKeys.dashboard.overview, exact: true },
        { key: queryKeys.dashboard.activity },
        { key: queryKeys.views.reports },
        { key: queryKeys.views.systemStatus, exact: true },
        { key: queryKeys.outstandingItems.pendingTotal, exact: true },
        { key: queryKeys.outstandingItems.pendingByProject },
        { key: queryKeys.commandPalette.search },
      );
    },
  });

  const addingProject = computed(() => addProjectMutation.isLoading.value);

  async function loadDashboard(): Promise<void> {
    dashboardEnabled.value = true;
    await queryAnswer(dashboardQuery);
  }

  /**
   * The project list as the server has it now; a network or server failure throws instead of reading as "no projects",
   * and only a cancel that nothing replaced (the app closing) answers `undefined`.
   */
  async function loadProjects(): Promise<ProjectRecord[] | undefined> {
    projectsEnabled.value = true;
    return await queryAnswer(projectsQuery);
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
        title: t("projects.switchToTracked", { name: project.name }),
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
      reloadAfterSave(PROJECT_LIST);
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
        title: t("projects.relocateConfirm", { name: project.name }),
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
    try {
      const result = await deleteProjectMutation.mutateAsync({ projectId: project.id, confirmationName });
      const { backupFileName, fileRewritten, keptByRestore } = result;
      const message = t("projects.projectPermanentlyDeletedPreDeletion", { backupFileName });
      showToast(withRewriteNote(message, fileRewritten), "success", undefined, { persist: !fileRewritten });
      deletionNotice.value = { projectName: project.name, backupFileName, fileRewritten, keptByRestore };
      return deletionNotice.value;
    } catch (error) {
      showToast(errorMessage(error, t("projects.theDeletionDidNotFinish")), "danger");
      return null;
    }
  }

  return {
    countedProjectId,
    projectSessionCount,
    projectGapCount,
    dashboard,
    projects,
    dashboardLoaded,
    projectsLoaded,
    projectsFailed,
    initialDataReady,
    initialDataFailed,
    trackedProjects,
    recentSessions,
    projectDeletionAudits,
    projectDeletionAuditsLoading,
    projectDeletionAuditsError,
    addingProject,
    loadDashboard,
    loadProjects,
    reloadProjects,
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
    deletionNotice,
    dismissDeletionNotice,
  };
});
