import { useQueryCache } from "@pinia/colada";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectGitSource, ProjectListRecord } from "@work-intelligence/core";
import { EMPTY_REPORT_LISTS } from "../helpers/report-page.js";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { useReportsStore } from "../../../apps/web/src/stores/reports.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { useHandoffImportStore } from "../../../apps/web/src/stores/handoff-import.js";
import { queryKeys } from "../../../apps/web/src/stores/query-keys.js";
import { nextTask } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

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
let requestStatus: string;

function respond({ url, method }: StoreRequest): unknown {
  const path = url.pathname;
  if (method === "GET") {
    if (readsFail) return jsonResponse({ error: "Fictional outage" }, 503);
    if (path === "/api/projects") return [project];
    if (path === "/api/reports") {
      return {
        outcome: "report",
        period: "week",
        range: { from: "2031-01-06", to: "2031-01-12" },
        ...EMPTY_REPORT_LISTS,
      };
    }
    if (path === "/api/reports/synthesis-state") {
      return {
        outcome: "report_synthesis_state",
        calendarKey: "c1:viewer",
        request: { id: "request-1", status: requestStatus },
        otherSummaries: [],
      };
    }
    if (path === "/api/reports/summaries") return { outcome: "report_summaries", summaries: [] };
    if (path === "/api/sessions/session-1") return { session: { id: "session-1", title: "First" } };
    if (path === "/api/imports/handoffs/preview") {
      return { outcome: "preview", project, handoffDirectory: "/work/alpha/.handoffs", items: [] };
    }
    if (path === "/api/sessions") return { items: [], pageInfo: { page: 1, pageSize: 10, total: 0 } };
    return {};
  }
  if (path === "/api/system/pick-folder") return { outcome: "folder_picked", path: "/work/moved", name: "moved" };
  if (path === "/api/projects/project-1/git-source")
    return { ...project, folderStatus: undefined, gitSource: followed };
  if (path.startsWith("/api/projects/project-1") && method === "DELETE") {
    return { outcome: "project_deleted", projectId: "project-1", backupFileName: "backup.sqlite", fileRewritten: true };
  }
  if (path === "/api/projects") return { ...project, status: "unregistered" };
  if (path.startsWith("/api/projects")) return project;
  if (path === "/api/reports/synthesis-requests") return { outcome: "report_synthesis_request" };
  if (path.endsWith("/retry")) return { outcome: "report_synthesis_request_retried" };
  if (path.endsWith("/cancel")) return { outcome: "report_synthesis_request_cancelled" };
  if (path.startsWith("/api/reports/summaries/")) return { outcome: "report_summary_deleted" };
  if (path === "/api/diagrams/diagram-1/void") return { outcome: "diagram_void_updated" };
  if (path === "/api/imports/handoffs") {
    return { outcome: "imported", imported: [], skipped: [], failures: [] };
  }
  return {};
}

const tones = () => mocks.showToast.mock.calls.map((call) => call[1]);

beforeEach(() => {
  readsFail = false;
  requestStatus = "failed";
  mocks.showToast.mockClear();
  harness = createStoreHarness(respond);
});

afterEach(async () => harness.cleanup());

describe("a write that succeeded is reported as succeeded when the reload after it fails", () => {
  it.each<[string, (store: ReturnType<typeof useProjectsStore>) => Promise<unknown>]>([
    ["add", (store) => store.addProject({ name: "Beta", rootPath: "/work/beta" })],
    ["status", (store) => store.updateProjectStatus(project, "ignored")],
    [
      "repository URL",
      (store) => store.updateProjectRepository(project, "https://example.invalid/alpha", null, vi.fn()),
    ],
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

  /** Answers every save with the URL somebody stored since. */
  const storedSince = (repositoryUrl: string) =>
    harness.setResponder((request) =>
      request.method === "PATCH"
        ? jsonResponse({ error: "changed", code: "project_repository_url_changed", details: { repositoryUrl } }, 409)
        : respond(request),
    );

  it("takes a repository URL refused because it is there already for saved", async () => {
    storedSince("https://example.invalid/mine");
    const onChanged = vi.fn();
    const store = useProjectsStore();
    await store.loadProjects();

    expect(await store.updateProjectRepository(project, " https://example.invalid/mine ", null, onChanged)).toBeNull();

    expect(onChanged).not.toHaveBeenCalled();
    expect(tones()).toEqual(["success"]);
    expect(harness.count("/api/projects")).toBeGreaterThan(1);
  });

  it("says which repository URL was stored since, and replaces it only when asked again", async () => {
    const theirs = "https://example.invalid/theirs";
    storedSince(theirs);
    const onChanged = vi.fn();
    const store = useProjectsStore();
    await store.loadProjects();

    expect(await store.updateProjectRepository(project, "https://example.invalid/mine", null, onChanged)).toContain(
      theirs,
    );

    expect(onChanged.mock.calls).toEqual([[theirs]]);
    expect(tones()).toEqual([]);
    expect(harness.calls.find(({ method }) => method === "PATCH")?.body).toEqual({
      repositoryUrl: "https://example.invalid/mine",
      expectedRepositoryUrl: null,
    });
  });

  it("shows a removed repository URL as removed before the list is read again", async () => {
    const linked = { ...project, repositoryUrl: "https://example.invalid/alpha" };
    harness.setResponder((request) =>
      request.method === "GET" && request.url.pathname === "/api/projects" ? [linked] : respond(request),
    );
    const store = useProjectsStore();
    await store.loadProjects();
    harness.setResponder((request) => (request.method === "GET" ? new Promise(() => undefined) : respond(request)));

    expect(await store.updateProjectRepository(linked, "", linked.repositoryUrl, vi.fn())).toBeNull();

    expect(store.projects).toEqual([project]);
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
    await eventually(() => expect(held).toBe(1));

    await store.updateProjectGitSource(project, { followWorktrees: true });
    release();
    await early.catch(() => undefined);
    await nextTask();

    expect(store.projects[0]?.gitSource).toEqual(followed);
  });

  it.each<[string, string, (store: ReturnType<typeof useReportsStore>) => Promise<void>]>([
    ["request", "completed", (store) => store.createReportSynthesisRequest()],
    ["retry", "failed", (store) => store.retryReportSynthesisRequest()],
    ["cancel", "processing", (store) => store.cancelReportSynthesisRequest()],
    [
      "version removal",
      "completed",
      (store) =>
        store.deleteReportSynthesisVersion({
          id: "old",
          title: "Older",
          isCurrent: false,
          createdAt: "2030-01-01T00:00:00.000Z",
        } as never),
    ],
  ])("report synthesis %s", async (_name, status, write) => {
    requestStatus = status;
    const store = useReportsStore();
    store.loadReport();
    await eventually(() => expect(store.reportSynthesisLoaded).toBe(true));
    readsFail = true;

    await write(store);

    expect(mocks.showToast).toHaveBeenCalledTimes(1);
  });

  it("diagram void", async () => {
    const store = useSessionsStore();
    await store.openSessionDetail("session-1");
    readsFail = true;

    await expect(
      store.setDiagramVoid({ diagramId: "diagram-1", sessionId: "session-1", voided: true, reason: "Outdated" }),
    ).resolves.toEqual({ outcome: "diagram_void_updated" });
    expect(harness.count("/api/sessions/session-1")).toBeGreaterThan(1);
  });

  it("handoff import", async () => {
    const projects = useProjectsStore();
    await projects.loadProjects();
    const store = useHandoffImportStore();
    await store.previewHandoffs(project);
    store.toggleHandoffSelection({ sourcePath: "done.md", decision: "eligible" } as never);
    readsFail = true;

    await store.applyHandoffImport();

    expect(harness.count("/api/projects")).toBeGreaterThan(1);
    expect(store.handoffImportError).toBe("");
  });
});
