import type {
  DeleteProjectResult,
  DashboardSummary,
  ImportDifferencesPage,
  ImportDifferencesQuery,
  ProjectDeletionAuditRecord,
  ProjectDeletionImpactResult,
  ProjectRecord,
  ProjectListRecord,
  ProjectDataExportPreview,
  ProjectDataExportResult,
  ProjectDataExportScope,
  ProjectDataImportHistory,
  ProjectDataImportInput,
  ProjectDataImportPreview,
  ProjectDataImportResult,
  ProjectDataImportStaged,
  ProjectDataImportStrategy,
  ProjectDataProjectCounts,
  ProjectDataStagedImportOptions,
  ProjectStatus,
} from "@work-intelligence/core";
import { EXPORT_UNREADABLE_CELLS_HEADER } from "@work-intelligence/core";
import { appendQuery, type ApiTransport } from "./transport";
import { t } from "../i18n";

/** The route changes one grant at a time. */
export type ProjectGitSourceChange = { checkoutRoot: string | null } | { followWorktrees: boolean };

/** An exported file, and how many damaged values it carries. */
export type ProjectDataDownload = { blob: Blob; fileName: string } & Pick<ProjectDataExportResult, "unreadableCells">;

export interface ProjectsApi {
  exportProjectData(scope: ProjectDataExportScope): Promise<ProjectDataDownload>;
  listProjectExportCounts(signal?: AbortSignal): Promise<ProjectDataProjectCounts[]>;
  previewProjectExport(scope: ProjectDataExportScope, signal?: AbortSignal): Promise<ProjectDataExportPreview>;
  previewProjectDataImport(input: ProjectDataImportInput): Promise<ProjectDataImportPreview>;
  importProjectData(input: ProjectDataImportInput): Promise<ProjectDataImportResult>;
  /** Streams the chosen file to the API as the raw request body; the renderer never reads or parses it. */
  stageProjectDataImport(
    file: File,
    strategy: ProjectDataImportStrategy,
    signal?: AbortSignal,
  ): Promise<ProjectDataImportStaged>;
  previewStagedProjectDataImport(
    stagingId: string,
    options: ProjectDataStagedImportOptions,
    signal?: AbortSignal,
  ): Promise<ProjectDataImportPreview>;
  listImportDifferences(
    stagingId: string,
    query: ImportDifferencesQuery,
    signal?: AbortSignal,
  ): Promise<ImportDifferencesPage>;
  importStagedProjectDataImport(
    stagingId: string,
    options: ProjectDataStagedImportOptions,
  ): Promise<ProjectDataImportResult>;
  discardStagedProjectDataImport(stagingId: string, options?: { keepalive?: boolean }): Promise<void>;
  getImportHistory(signal?: AbortSignal): Promise<ProjectDataImportHistory>;
  getDashboard(signal?: AbortSignal): Promise<DashboardSummary>;
  listProjects(signal?: AbortSignal): Promise<ProjectListRecord[]>;
  listProjectDeletionAudits(signal?: AbortSignal): Promise<ProjectDeletionAuditRecord[]>;
  createProject(input: { name: string; rootPath: string }, signal?: AbortSignal): Promise<ProjectRecord>;
  updateProject(
    projectId: string,
    input: {
      name?: string;
      status?: ProjectStatus;
      repositoryUrl?: string | null;
      expectedRepositoryUrl?: string | null;
    },
    signal?: AbortSignal,
  ): Promise<ProjectRecord>;
  updateProjectLocation(
    projectId: string,
    input: { rootPath: string; confirmedTrackedScope: boolean },
    signal?: AbortSignal,
  ): Promise<ProjectRecord>;
  updateProjectGitSource(
    projectId: string,
    input: ProjectGitSourceChange,
    signal?: AbortSignal,
  ): Promise<ProjectRecord>;
  getProjectDeletionImpact(projectId: string, signal?: AbortSignal): Promise<ProjectDeletionImpactResult>;
  deleteProject(projectId: string, confirmationName: string, signal?: AbortSignal): Promise<DeleteProjectResult>;
}

function stagedPath(stagingId: string, suffix = ""): string {
  return `/api/import/staged/${encodeURIComponent(stagingId)}${suffix}`;
}

export function createProjectsApi(client: ApiTransport): ProjectsApi {
  return {
    previewProjectDataImport(input: ProjectDataImportInput): Promise<ProjectDataImportPreview> {
      return client.write<ProjectDataImportPreview>("/api/import/preview", "POST", input);
    },

    importProjectData(input: ProjectDataImportInput): Promise<ProjectDataImportResult> {
      return client.write<ProjectDataImportResult>("/api/import", "POST", input);
    },

    stageProjectDataImport(
      file: File,
      strategy: ProjectDataImportStrategy,
      signal?: AbortSignal,
    ): Promise<ProjectDataImportStaged> {
      // fetch streams a File body from disk, so a file far larger than memory-friendly JSON never enters the renderer.
      return client.request<ProjectDataImportStaged>(appendQuery("/api/import/staged", { strategy }), {
        method: "POST",
        body: file,
        signal,
      });
    },

    getImportHistory(signal?: AbortSignal): Promise<ProjectDataImportHistory> {
      return client.request<ProjectDataImportHistory>("/api/import/history", { signal });
    },

    previewStagedProjectDataImport(
      stagingId: string,
      options: ProjectDataStagedImportOptions,
      signal?: AbortSignal,
    ): Promise<ProjectDataImportPreview> {
      return client.write<ProjectDataImportPreview>(stagedPath(stagingId, "/preview"), "POST", options, signal);
    },

    listImportDifferences(
      stagingId: string,
      query: ImportDifferencesQuery,
      signal?: AbortSignal,
    ): Promise<ImportDifferencesPage> {
      return client.write<ImportDifferencesPage>(stagedPath(stagingId, "/differences"), "POST", query, signal);
    },

    importStagedProjectDataImport(
      stagingId: string,
      options: ProjectDataStagedImportOptions,
    ): Promise<ProjectDataImportResult> {
      return client.write<ProjectDataImportResult>(stagedPath(stagingId), "POST", options);
    },

    async discardStagedProjectDataImport(stagingId: string, options?: { keepalive?: boolean }): Promise<void> {
      await client.send(stagedPath(stagingId), "DELETE", {}, undefined, options?.keepalive === true);
    },

    getDashboard(signal?: AbortSignal): Promise<DashboardSummary> {
      return client.request<DashboardSummary>("/api/dashboard", { signal });
    },

    listProjects(signal?: AbortSignal): Promise<ProjectListRecord[]> {
      return client.request<ProjectListRecord[]>("/api/projects", { signal });
    },

    listProjectDeletionAudits(signal?: AbortSignal): Promise<ProjectDeletionAuditRecord[]> {
      return client.request<ProjectDeletionAuditRecord[]>("/api/project-deletion-audits", { signal });
    },

    createProject(input: { name: string; rootPath: string }, signal?: AbortSignal): Promise<ProjectRecord> {
      return client.write<ProjectRecord>("/api/projects", "POST", input, signal);
    },

    updateProject(
      projectId: string,
      input: {
        name?: string;
        status?: ProjectStatus;
        repositoryUrl?: string | null;
        expectedRepositoryUrl?: string | null;
      },
      signal?: AbortSignal,
    ): Promise<ProjectRecord> {
      return client.write<ProjectRecord>(`/api/projects/${encodeURIComponent(projectId)}`, "PATCH", input, signal);
    },

    updateProjectLocation(
      projectId: string,
      input: { rootPath: string; confirmedTrackedScope: boolean },
      signal?: AbortSignal,
    ): Promise<ProjectRecord> {
      return client.write<ProjectRecord>(
        `/api/projects/${encodeURIComponent(projectId)}/location`,
        "PATCH",
        input,
        signal,
      );
    },

    updateProjectGitSource(
      projectId: string,
      input: ProjectGitSourceChange,
      signal?: AbortSignal,
    ): Promise<ProjectRecord> {
      return client.write<ProjectRecord>(
        `/api/projects/${encodeURIComponent(projectId)}/git-source`,
        "PATCH",
        input,
        signal,
      );
    },

    getProjectDeletionImpact: (projectId, signal) =>
      client.request<ProjectDeletionImpactResult>(`/api/projects/${encodeURIComponent(projectId)}/deletion-impact`, {
        signal,
      }),

    deleteProject(projectId: string, confirmationName: string, signal?: AbortSignal): Promise<DeleteProjectResult> {
      return client.write<DeleteProjectResult>(
        `/api/projects/${encodeURIComponent(projectId)}`,
        "DELETE",
        {
          confirmationName,
        },
        signal,
      );
    },

    async exportProjectData(scope: ProjectDataExportScope): Promise<ProjectDataDownload> {
      const { blob, headers } = await client.download("/api/export", scope, t("api.couldNotExportProjectData"));
      const fileName =
        "work-intelligence-projects-" + new Date().toLocaleDateString("sv-SE").replace(/-/g, "") + ".json";
      return { blob, fileName, unreadableCells: Number(headers.get(EXPORT_UNREADABLE_CELLS_HEADER)) };
    },

    async listProjectExportCounts(signal?: AbortSignal): Promise<ProjectDataProjectCounts[]> {
      const answer = await client.request<{ projects: ProjectDataProjectCounts[] }>("/api/export/projects", { signal });
      return answer.projects;
    },

    previewProjectExport(scope: ProjectDataExportScope, signal?: AbortSignal): Promise<ProjectDataExportPreview> {
      return client.write<ProjectDataExportPreview>("/api/export/preview", "POST", scope, signal);
    },
  };
}
