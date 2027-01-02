import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { ProjectListRecord, UndeterminedReports } from "@work-intelligence/core";
import { eventually } from "../../helpers/eventually.js";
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
let undeterminedReports: UndeterminedReports | undefined;
let impactFails: boolean;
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
      undeterminedReports,
    };
  }
  if (url.pathname.endsWith("/deletion-impact")) {
    if (impactFails) throw new Error("offline");
    return {
      outcome: "project_deletion_impact",
      projectId: "project-1",
      undeterminedReports: undeterminedReports ?? { items: [], count: 0 },
    };
  }
  return url.pathname === "/api/projects" ? [project] : {};
}

beforeEach(() => {
  mocks.showToast.mockClear();
  keptByRestore = undefined;
  undeterminedReports = undefined;
  impactFails = false;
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

describe("the reports a project deletion cannot decide on", () => {
  const reports = (count: number): UndeterminedReports => ({
    count,
    items: Array.from({ length: Math.min(count, 50) }, (_, index) => ({
      id: `report-${index}`,
      title: `Report ${index}`,
      period: "day",
      rangeFrom: "2031-01-02",
      rangeTo: "2031-01-02",
    })),
  });
  const ask = () => {
    const store = useProjectsStore();
    store.deletionImpactProjectId = project.id;
    return store;
  };
  const asked = () => harness.count(`/api/projects/${project.id}/deletion-impact`);

  it("names them while the deletion is asked about", async () => {
    undeterminedReports = reports(7);
    const store = ask();
    await eventually(() => expect(store.deletionImpactNote).not.toBe(""));
    for (const text of ["Report 0 (2031/01/02)", "Report 4", "7"]) expect(store.deletionImpactNote).toContain(text);
    expect(store.deletionImpactNote).not.toContain("Report 5");
  });

  it("says nothing when there is none, and asks nothing before a deletion is asked about", async () => {
    useProjectsStore();
    await nextTick();
    expect(asked()).toBe(0);
    const store = ask();
    await eventually(() => expect(asked()).toBe(1));
    await new Promise((resolve) => setTimeout(resolve));
    expect(store.deletionImpactNote).toBe("");
  });

  it("says so when they could not be read", async () => {
    impactFails = true;
    const store = ask();
    await eventually(() => expect(store.deletionImpactNote).toBe(t("projects.undeterminedReportsFailed")));
  });

  it("keeps them in the notice after it", async () => {
    undeterminedReports = reports(1);
    fileRewritten = true;
    await useProjectsStore().deleteProject(project, "Alpha");
    expect(useProjectsStore().deletionNotice?.undeterminedReports).toEqual(undeterminedReports);
  });
});
