import {
  createProjectInputSchema,
  deleteProjectInputSchema,
  projectDeletionImpactInputSchema,
  updateProjectGitSourceInputSchema,
  updateProjectInputSchema,
  updateProjectLocationInputSchema,
  flattenInputError,
} from "@work-intelligence/schema";
import {
  ProjectDeletionError,
  ProjectGitSourceError,
  ProjectLocationError,
  RepositoryUrlChangedError,
} from "@work-intelligence/storage";
import { inspectProjectFolder, readJsonBody, sendError, sendJson, withProjectFolderStatus } from "../http.js";
import { parseRequestInput, validatedRoute, type Route, type RouteContext } from "./router.js";

async function deleteProject({ services, request, response, params }: RouteContext): Promise<void> {
  const parsed = parseRequestInput(deleteProjectInputSchema, await readJsonBody(request));
  if (!parsed.success) {
    sendError(
      response,
      400,
      "Invalid project deletion confirmation.",
      flattenInputError(parsed.error),
      "invalid_project_deletion_confirmation",
    );
    return;
  }
  try {
    sendJson(
      response,
      200,
      await services.backgroundStore.deleteProject(params.projectId!, parsed.data.confirmationName),
    );
  } catch (error) {
    if (!(error instanceof ProjectDeletionError)) {
      throw error;
    }
    switch (error.code) {
      case "project_not_found":
        sendError(response, 404, "Project not found.", undefined, error.code);
        return;
      case "project_name_mismatch":
        sendError(response, 409, "The confirmation name does not match the project name.", undefined, error.code);
        return;
      case "project_backup_failed":
        sendError(
          response,
          503,
          "The required pre-deletion backup could not be created; the project was not deleted.",
          undefined,
          error.code,
        );
        return;
      case "project_delete_failed":
        sendError(
          response,
          500,
          "Project deletion failed; the pre-deletion backup is preserved.",
          undefined,
          error.code,
        );
        return;
    }
  }
}

async function updateLocation({ store, request, response, params }: RouteContext): Promise<void> {
  const parsed = parseRequestInput(updateProjectLocationInputSchema, await readJsonBody(request));
  if (!parsed.success) {
    sendError(
      response,
      400,
      "重新指定專案位置的資料無效。",
      flattenInputError(parsed.error),
      "project_location_invalid",
    );
    return;
  }
  if (inspectProjectFolder(parsed.data.rootPath) !== "found") {
    sendError(response, 400, "選擇的位置不是可用的資料夾。", undefined, "project_location_invalid");
    return;
  }
  try {
    sendJson(
      response,
      200,
      store.updateProjectLocation(params.projectId!, parsed.data.rootPath, parsed.data.confirmedTrackedScope),
    );
  } catch (error) {
    if (!(error instanceof ProjectLocationError)) throw error;
    if (error.code === "project_not_found") {
      sendError(response, 404, "找不到指定專案。", undefined, error.code);
    } else if (error.code === "project_location_confirmation_required") {
      sendError(response, 409, "記錄中的專案需要先確認擴大 Agent 可讀取的範圍。", undefined, error.code);
    } else {
      sendError(response, 409, "新資料夾與其他專案的根目錄重疊。", undefined, error.code);
    }
  }
}

async function updateGitSource({ store, request, response, params }: RouteContext): Promise<void> {
  const parsed = parseRequestInput(updateProjectGitSourceInputSchema, await readJsonBody(request));
  if (!parsed.success) {
    sendError(response, 400, "設定專案 Git 來源的資料無效。", flattenInputError(parsed.error));
    return;
  }
  const projectId = params.projectId!;
  try {
    sendJson(
      response,
      200,
      "checkoutRoot" in parsed.data
        ? await store.setProjectCheckoutRoot(projectId, parsed.data.checkoutRoot)
        : await store.setProjectFollowWorktrees(projectId, parsed.data.followWorktrees),
    );
  } catch (error) {
    if (!(error instanceof ProjectGitSourceError)) throw error;
    switch (error.code) {
      case "project_not_found":
        sendError(response, 404, "找不到指定專案。", undefined, error.code);
        return;
      case "git_source_not_checkout":
        sendError(response, 409, "選擇的位置不是可辨識的 Git checkout。", undefined, error.code);
        return;
      case "git_source_not_containing":
        sendError(response, 409, "專案資料夾不在選擇的 Git checkout 之內。", undefined, error.code);
        return;
      case "git_source_not_witnessed":
        sendError(response, 409, "Git 在專案資料夾回報的不是選擇的 checkout，沒有變更設定。", undefined, error.code);
        return;
      case "follow_requires_own_checkout":
        sendError(response, 409, "專案資料夾本身必須是 Git checkout，才能跟隨其他 worktree。", undefined, error.code);
        return;
      case "conflict":
        sendError(response, 409, "專案設定在檢查期間變更，請重新整理後再試。", undefined, error.code);
        return;
    }
  }
}

async function updateProject({ store, request, response, params }: RouteContext): Promise<void> {
  const parsed = parseRequestInput(updateProjectInputSchema, await readJsonBody(request));
  if (!parsed.success) {
    sendError(response, 400, "Invalid project update payload.", flattenInputError(parsed.error));
    return;
  }
  try {
    const project = store.updateProject(params.projectId!, parsed.data);
    if (project) sendJson(response, 200, project);
    else sendError(response, 404, "Project not found.");
  } catch (error) {
    if (!(error instanceof RepositoryUrlChangedError)) throw error;
    sendError(
      response,
      409,
      "The repository URL was changed after the form was opened; nothing was written.",
      { repositoryUrl: error.current },
      "project_repository_url_changed",
    );
  }
}

export const projectRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/projects",
    handler: ({ store, response }) =>
      sendJson(response, 200, store.listProjectsWithGitSource().map(withProjectFolderStatus)),
  },
  {
    method: "GET",
    pattern: "/api/project-deletion-audits",
    handler: ({ store, response }) => sendJson(response, 200, store.listProjectDeletionAudits()),
  },
  {
    method: "POST",
    pattern: "/api/projects",
    handler: validatedRoute(
      createProjectInputSchema,
      "Invalid project payload.",
      ({ request }) => readJsonBody(request),
      ({ store }, data) => store.addProject(data.name, data.rootPath),
      201,
    ),
  },
  {
    method: "GET",
    pattern: "/api/projects/:projectId/deletion-impact",
    handler: validatedRoute(
      projectDeletionImpactInputSchema,
      "Invalid project deletion impact request.",
      ({ params }) => ({ projectId: params.projectId }),
      ({ store }, data) => store.getProjectDeletionImpact(data.projectId),
    ),
  },
  { method: "DELETE", pattern: "/api/projects/:projectId", handler: deleteProject },
  { method: "PATCH", pattern: "/api/projects/:projectId/location", handler: updateLocation },
  { method: "PATCH", pattern: "/api/projects/:projectId/git-source", handler: updateGitSource },
  { method: "PATCH", pattern: "/api/projects/:projectId", handler: updateProject },
];
