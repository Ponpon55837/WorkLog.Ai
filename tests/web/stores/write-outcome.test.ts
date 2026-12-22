import { useQueryCache } from "@pinia/colada";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectGitSource, ProjectListRecord } from "@work-intelligence/core";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { queryKeys } from "../../../apps/web/src/stores/query-keys.js";

const mocks = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: mocks.showToast }) }));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction: async () => true }));

const project: ProjectListRecord = {
  id: "project-1",
  name: "Alpha",
  rootPath: "/work/alpha",
  status: "tracked",
  createdAt: "2031-01-01T00:00:00.000Z",
  updatedAt: "2031-01-01T00:00:00.000Z",
  folderStatus: "found",
  gitSource: { state: "own", followWorktrees: false },
};
const followed: ProjectGitSource = { state: "own", followWorktrees: true };

let harness: ReturnType<typeof createStoreHarness>;
/** Set once the views have their data: every read from then on fails, while writes still succeed. */
let readsFail: boolean;

function respond({ url, method }: StoreRequest): unknown {
  const path = url.pathname;
  if (method === "GET") {
    if (readsFail) return jsonResponse({ error: "Fictional outage" }, 503);
    if (path === "/api/projects") return [project];
    return {};
  }
  if (path === "/api/system/pick-folder") return { outcome: "folder_picked", path: "/work/moved", name: "moved" };
  if (path === "/api/projects/project-1/git-source")
    return { ...project, folderStatus: undefined, gitSource: followed };
  if (path.startsWith("/api/projects/project-1") && method === "DELETE") {
    return { outcome: "project_deleted", projectId: "project-1", backupFileName: "backup.sqlite" };
  }
  if (path.startsWith("/api/projects")) return project;
  return {};
}

const tones = () => mocks.showToast.mock.calls.map((call) => call[1]);

beforeEach(() => {
  readsFail = false;
  mocks.showToast.mockClear();
  harness = createStoreHarness(respond);
});

afterEach(async () => harness.cleanup());

describe("a write that succeeded is reported as succeeded when the reload after it fails", () => {
  it.each<[string, (store: ReturnType<typeof useProjectsStore>) => Promise<unknown>]>([
    ["add", (store) => store.addProject({ name: "Beta", rootPath: "/work/beta" })],
    ["status", (store) => store.updateProjectStatus(project, "ignored")],
    ["repository URL", (store) => store.updateProjectRepository(project, "https://example.invalid/alpha")],
    ["location", (store) => store.updateProjectLocation(project)],
    ["Git source", (store) => store.updateProjectGitSource(project, { followWorktrees: true })],
    ["deletion", (store) => store.deleteProject(project, "Alpha")],
  ])("project %s", async (_name, write) => {
    const store = useProjectsStore();
    await store.loadProjects();
    readsFail = true;

    await write(store);

    expect(harness.count("/api/projects")).toBeGreaterThan(1);
    expect(tones()).toEqual(["success"]);
  });

  it("keeps the saved Git source in the list when the reload fails", async () => {
    const store = useProjectsStore();
    await store.loadProjects();
    readsFail = true;

    expect(await store.updateProjectGitSource(project, { followWorktrees: true })).toBeNull();

    expect(store.projects).toEqual([{ ...project, gitSource: followed }]);
  });

  it("does not let a list read that started before the save put the old Git source back", async () => {
    const store = useProjectsStore();
    await store.loadProjects();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    harness.setResponder(async (request) => {
      if (request.url.pathname === "/api/projects" && request.method === "GET" && held++ === 0) {
        await gate;
        return [project];
      }
      if (request.method === "GET") return jsonResponse({ error: "Fictional outage" }, 503);
      return respond(request);
    });
    const early = useQueryCache().invalidateQueries({ key: queryKeys.projects.list, exact: true });
    await vi.waitFor(() => expect(held).toBe(1));

    await store.updateProjectGitSource(project, { followWorktrees: true });
    release();
    await early.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(store.projects[0]?.gitSource).toEqual(followed);
  });
});
