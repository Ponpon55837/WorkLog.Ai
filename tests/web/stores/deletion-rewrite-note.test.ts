import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectListRecord } from "@work-intelligence/core";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { useRecordVoid } from "../../../apps/web/src/composables/useRecordVoid.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { withRewriteNote } from "../../../apps/web/src/utils/format.js";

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

let harness: ReturnType<typeof createStoreHarness>;
let fileRewritten: boolean;
let keptByRestore: { folder: string; count: number } | undefined;

function respond({ url, method }: StoreRequest): unknown {
  if (method === "DELETE" && url.pathname.startsWith("/api/sessions/")) {
    return { outcome: "session_deleted", sessionId: "session-1", backupFileName: "backup.sqlite", fileRewritten };
  }
  if (method === "DELETE") {
    return {
      outcome: "project_deleted",
      projectId: "project-1",
      backupFileName: "backup.sqlite",
      fileRewritten,
      keptByRestore,
    };
  }
  return url.pathname === "/api/projects" ? [project] : {};
}

beforeEach(() => {
  mocks.showToast.mockClear();
  keptByRestore = undefined;
  harness = createStoreHarness(respond);
});

afterEach(async () => harness.cleanup());

const toast = () => mocks.showToast.mock.calls.at(-1)?.[0] as string;
const persisted = () => (mocks.showToast.mock.calls.at(-1)?.[3] as { persist?: boolean } | undefined)?.persist;

describe.each([false, true])("a permanent deletion whose fileRewritten is %s", (rewritten) => {
  const note = () => t("common.databaseFileNotRewritten");

  beforeEach(() => {
    fileRewritten = rewritten;
  });

  it("says so after a project is deleted, in the toast and the notice", async () => {
    const notice = await useProjectsStore().deleteProject(project, "Alpha");

    expect(notice?.fileRewritten).toBe(rewritten);
    expect(toast().includes(note())).toBe(!rewritten);
    expect(persisted()).toBe(!rewritten);
    expect(useProjectsStore().deletionNotice).toEqual(notice);
    useProjectsStore().dismissDeletionNotice();
    expect(useProjectsStore().deletionNotice).toBeNull();
    expect(withRewriteNote("Done.", rewritten)).toBe(rewritten ? "Done." : `Done. ${note()}`);
  });

  it("says so after a Session is deleted", async () => {
    await useRecordVoid().deleteVoidedSession({
      type: "session",
      id: "session-1",
      sessionId: "session-1",
      title: "First",
    });

    expect(toast().startsWith(t("session.sessionDeleted", { backupFileName: "backup.sqlite" }))).toBe(true);
    expect(toast().includes(note())).toBe(!rewritten);
    expect(persisted()).toBe(!rewritten);
  });
});

it("the notice of a deleted project names the earlier databases a restore kept only when there are some", async () => {
  fileRewritten = true;
  expect((await useProjectsStore().deleteProject(project, "Alpha"))?.keptByRestore).toBeUndefined();
  keptByRestore = { folder: "/synthetic/data", count: 2 };
  await useProjectsStore().deleteProject(project, "Alpha");
  expect(useProjectsStore().deletionNotice?.keptByRestore).toEqual(keptByRestore);
});
