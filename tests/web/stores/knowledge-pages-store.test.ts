import { useQueryCache } from "@pinia/colada";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { useKnowledgePagesStore } from "../../../apps/web/src/stores/knowledge-pages.js";
import { refresh } from "../../../apps/web/src/composables/useAppRefresh.js";
import { queryKeys } from "../../../apps/web/src/stores/query-keys.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { formatDate } from "../../../apps/web/src/utils/format";
import { letPass } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

const mocks = vi.hoisted(() => ({ showToast: vi.fn(), confirmAction: vi.fn(async () => true) }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: mocks.showToast }) }));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction: mocks.confirmAction }));

const page = {
  id: "page-1",
  projectId: "project-1",
  slug: "pitfalls",
  title: "常見陷阱",
  question: "What went wrong?",
  sections: [{ heading: "Build", content: "Build first.", sourceSessionIds: ["session-1"] }],
  version: 2,
  status: "has_new_data",
  newSessionCount: 3,
  createdAt: "2030-01-01T00:00:00.000Z",
  updatedAt: "2030-01-02T00:00:00.000Z",
};

let harness: ReturnType<typeof createStoreHarness>;

let fileRewritten: boolean;
const named = t("recordMark.at", { name: page.title, time: formatDate(page.createdAt) });

function summary(version: number) {
  return { id: `v${version}`, version, title: `${page.title} ${version}`, author: "web", createdAt: page.createdAt };
}

function sectionsOf(version: number) {
  return [{ heading: "Build", content: `Version ${version} text.`, sourceSessionIds: ["session-1"] }];
}

function responder({ url, method }: StoreRequest): unknown {
  if (url.pathname === "/api/knowledge-pages" && method === "GET") {
    return url.searchParams.get("projectRoot") === "/paused"
      ? { outcome: "skipped", reason: "此專案已暫停記錄。" }
      : { outcome: "knowledge_pages", items: [page] };
  }
  if (url.pathname === "/api/knowledge-pages/page-1/versions") {
    // The first page lists version 2 and a cursor; the cursor page lists version 1.
    return url.searchParams.get("cursor") === "older"
      ? {
          outcome: "knowledge_page_version_list",
          pageId: "page-1",
          versions: [summary(1)],
          completeness: { state: "complete" },
        }
      : {
          outcome: "knowledge_page_version_list",
          pageId: "page-1",
          versions: [summary(2)],
          completeness: { state: "partial", reason: "page_limit", nextCursor: "older" },
          total: 2,
        };
  }
  if (url.pathname === "/api/knowledge-pages/page-1/version-count") {
    // More than the list shows: the count is the page's whole history, read for the delete confirmation alone.
    return { outcome: "knowledge_page_version_count", pageId: "page-1", versionCount: 7 };
  }
  const versionRead = /^\/api\/knowledge-pages\/page-1\/versions\/(v\d)$/.exec(url.pathname);
  if (versionRead) {
    const number = Number(versionRead[1]!.slice(1));
    if (number === 9)
      return { outcome: "not_found", pageId: "page-1", reason: "Knowledge page version does not exist." };
    return {
      outcome: "knowledge_page_version",
      version: { ...summary(number), pageId: "page-1", question: page.question, sections: sectionsOf(number) },
      isCurrent: number === page.version,
      ...(number > 1 ? { previousVersionId: `v${number - 1}` } : {}),
      sources: [{ id: "session-1", title: `Source of version ${number}` }],
    };
  }
  if (url.pathname === "/api/knowledge-pages/update-requests") {
    return { outcome: "knowledge_page_update_requested", page };
  }
  if (url.pathname === "/api/knowledge-pages/page-1" && method === "PATCH") {
    return { outcome: "knowledge_page_updated", page: { ...page, version: 3 } };
  }
  if (url.pathname === "/api/knowledge-pages/page-1" && method === "DELETE") {
    return {
      outcome: "knowledge_page_deleted",
      pageId: "page-1",
      projectId: "project-1",
      slug: page.slug,
      fileRewritten,
    };
  }
  return {};
}

beforeEach(() => {
  fileRewritten = true;
  harness = createStoreHarness(responder);
  mocks.showToast.mockClear();
  mocks.confirmAction.mockReset().mockResolvedValue(true);
});

afterEach(async () => harness.cleanup());

describe("Knowledge pages store", () => {
  it("lists pages per project, counts stale pages, and reports a skipped project", async () => {
    const store = useKnowledgePagesStore();
    store.setListActive(true, "/projects/a");
    await eventually(() => expect(store.pages).toHaveLength(1));
    expect(store.newDataCount).toBe(1);
    expect(harness.calls.at(-1)?.url.searchParams.get("projectRoot")).toBe("/projects/a");

    store.setListActive(true, "/paused");
    await eventually(() => expect(store.pagesError).toBe("此專案已暫停記錄。"));
    expect(store.pages).toEqual([]);
  });

  it("loads the open page's versions and sources, and refreshes after an edit or request", async () => {
    const store = useKnowledgePagesStore();
    store.setListActive(true);
    store.showPage("page-1");
    await eventually(() => expect(store.versions).toHaveLength(1));
    expect(store.openPage?.id).toBe("page-1");
    // The current version's sources come from its own read by ID.
    await eventually(() => expect(store.sources).toEqual([{ id: "session-1", title: "Source of version 2" }]));
    expect(harness.calls.some((call) => call.url.pathname.endsWith("/versions/v2"))).toBe(true);

    const listCalls = harness.count("/api/knowledge-pages");
    await expect(store.updatePage({ pageId: "page-1", sections: page.sections })).resolves.toMatchObject({
      outcome: "knowledge_page_updated",
    });
    await expect(store.requestUpdate({ projectRoot: "/projects/a", slug: "pitfalls" })).resolves.toMatchObject({
      outcome: "knowledge_page_update_requested",
    });
    await eventually(() => expect(harness.count("/api/knowledge-pages")).toBeGreaterThan(listCalls));
    await store.reload();

    store.closePage();
    expect(store.openPage).toBeNull();
  });

  it("keeps the versions and the shown text while they are read again in the background", async () => {
    const store = useKnowledgePagesStore();
    store.setListActive(true);
    store.showPage("page-1");
    await eventually(() => expect(store.versions).toHaveLength(1));
    store.showVersion("v1");
    await eventually(() => expect(store.shownVersion?.id).toBe("v1"));
    const answers: Array<() => void> = [];
    harness.setResponder((request) =>
      request.url.pathname.includes("/versions")
        ? new Promise((resolve) => answers.push(() => resolve(responder(request))))
        : responder(request),
    );
    const reread = useQueryCache().invalidateQueries({ key: ["knowledge"] });
    await eventually(() => expect(answers).toHaveLength(2));
    expect([store.versionsLoading, store.shownVersionLoading]).toEqual([false, false]);
    expect(store.versions).toHaveLength(1);
    for (const answer of answers) answer();
    await reread;
  });

  it("reads older versions by cursor, shows one by ID, compares with its predecessor and reports an unreadable one", async () => {
    const store = useKnowledgePagesStore();
    store.setListActive(true);
    store.showPage("page-1");
    await eventually(() => expect(store.hasOlderVersions).toBe(true));
    expect(store.versionsTotal).toBe(2);
    await store.loadOlderVersions();
    expect(store.versionsTotal).toBe(2);
    expect(store.versions.map((version) => version.id)).toEqual(["v2", "v1"]);
    expect(store.hasOlderVersions).toBe(false);
    expect(harness.calls.find((call) => call.url.searchParams.get("cursor") === "older")).toBeDefined();

    store.showVersion("v1");
    await eventually(() => expect(store.shownVersion?.sections[0]?.content).toBe("Version 1 text."));
    expect(store.sources).toEqual([{ id: "session-1", title: "Source of version 1" }]);
    expect(store.previousVersionId).toBeUndefined();

    store.showVersion(null);
    store.comparing = true;
    await eventually(() => expect(store.previousVersion?.version).toBe(1));
    expect(store.shownVersion).toBeUndefined();

    // Picking the current version shows the current page, not a historical copy of it.
    store.showVersion("v2");
    expect(store.shownVersionId).toBeNull();

    store.showVersion("v9");
    await eventually(() => expect(store.shownVersionUnavailable).toBe(true));
    expect(store.shownVersion).toBeUndefined();
  });

  it("compares with the version before the shown one even when the loaded list does not hold it", async () => {
    const store = useKnowledgePagesStore();
    store.setListActive(true);
    store.showPage("page-1");
    await eventually(() => expect(store.versions.map((version) => version.id)).toEqual(["v2"]));
    store.comparing = true;
    await eventually(() => expect(store.previousVersion?.id).toBe("v1"));
    expect(store.versions.map((version) => version.id)).toEqual(["v2"]);
  });

  it("loads the newest stored version in full for the editor's merge", async () => {
    const store = useKnowledgePagesStore();
    await expect(store.loadLatestPage("page-1")).resolves.toMatchObject({
      id: "v2",
      version: 2,
      title: `${page.title} 2`,
      sections: sectionsOf(2),
    });
    // One summary names the newest version; the list's default 50 are not read for it.
    expect(
      harness.calls
        .find((call) => call.url.pathname === "/api/knowledge-pages/page-1/versions")
        ?.url.searchParams.get("limit"),
    ).toBe("1");
  });

  it("keeps a committed edit successful when a background refresh is superseded", async () => {
    const store = useKnowledgePagesStore();
    const refresh = vi
      .spyOn(useQueryCache(), "invalidateQueries")
      .mockRejectedValue(new DOMException("Superseded refresh", "AbortError"));
    await expect(store.updatePage({ pageId: "page-1", sections: page.sections })).resolves.toMatchObject({
      outcome: "knowledge_page_updated",
    });
    expect(harness.count("/api/knowledge-pages/page-1", "PATCH")).toBe(1);
    expect(refresh).toHaveBeenCalled();
    refresh.mockRestore();
  });

  it("deletes the open page only after a confirmation naming its version count, then closes it", async () => {
    const store = useKnowledgePagesStore();
    store.setListActive(true);
    store.showPage("page-1");
    await eventually(() => expect(store.versions.map((version) => version.version)).toEqual([2]));
    // Opening the page and its history does not count the versions; the confirmation does, each time it asks.
    expect(harness.count("/api/knowledge-pages/page-1/version-count")).toBe(0);
    mocks.confirmAction.mockResolvedValueOnce(false);

    await store.deleteOpenPage();
    expect(harness.count("/api/knowledge-pages/page-1/version-count")).toBe(1);
    expect(harness.count("/api/knowledge-pages/page-1", "DELETE")).toBe(0);
    expect(store.openPage?.id).toBe("page-1");

    const listCalls = harness.count("/api/knowledge-pages");
    await store.deleteOpenPage();

    expect(mocks.confirmAction).toHaveBeenLastCalledWith(
      expect.objectContaining({
        danger: true,
        message: t("knowledge.knowledgePageWillBeDeleted", { title: named, versionCount: 7 }),
      }),
    );
    // The deletion carries the number the confirmation named; the server checks it in the deletion's transaction.
    expect(harness.calls.find((call) => call.method === "DELETE")).toMatchObject({
      body: { confirm: true, expectedVersionCount: 7 },
    });
    expect(store.openPageId).toBeNull();
    expect(mocks.showToast).toHaveBeenCalledWith(
      t("knowledge.knowledgePageDeleted", { title: page.title }),
      "success",
      undefined,
      { persist: false },
    );
    await eventually(() => expect(harness.count("/api/knowledge-pages")).toBeGreaterThan(listCalls));
  });

  it("says so when the file was not rewritten after the deletion", async () => {
    fileRewritten = false;
    const store = useKnowledgePagesStore();
    store.setListActive(true);
    store.showPage("page-1");
    await eventually(() => expect(store.openPage?.id).toBe("page-1"));

    await store.deleteOpenPage();

    const message = t("knowledge.knowledgePageDeleted", { title: page.title });
    expect(mocks.showToast).toHaveBeenCalledWith(
      `${message} ${t("common.databaseFileNotRewritten")}`,
      "success",
      undefined,
      { persist: true },
    );
  });

  it("asks nothing and deletes nothing when the page is gone, says so in the interface language and closes it", async () => {
    const store = useKnowledgePagesStore();
    store.setListActive(true);
    store.showPage("page-1");
    await eventually(() => expect(store.openPage?.id).toBe("page-1"));
    harness.setResponder((request) =>
      request.url.pathname.endsWith("/version-count")
        ? { outcome: "not_found", pageId: "page-1", reason: "Knowledge page does not exist." }
        : responder(request),
    );
    const listCalls = harness.count("/api/knowledge-pages");

    await store.deleteOpenPage();

    expect(mocks.confirmAction).not.toHaveBeenCalled();
    expect(harness.count("/api/knowledge-pages/page-1", "DELETE")).toBe(0);
    expect(mocks.showToast).toHaveBeenCalledWith(t("format.knowledgePageNotFoundRefresh"), "danger");
    expect(store.openPageId).toBeNull();
    await eventually(() => expect(harness.count("/api/knowledge-pages")).toBeGreaterThan(listCalls));
  });

  it("names a skipped project in the interface language, not the server's reason", async () => {
    const store = useKnowledgePagesStore();
    store.setListActive(true);
    store.showPage("page-1");
    await eventually(() => expect(store.openPage?.id).toBe("page-1"));
    harness.setResponder((request) =>
      request.url.pathname.endsWith("/version-count")
        ? { outcome: "skipped", projectStatus: "paused", reason: "Project recording is paused." }
        : responder(request),
    );

    await store.deleteOpenPage();

    expect(mocks.confirmAction).not.toHaveBeenCalled();
    expect(mocks.showToast).toHaveBeenCalledWith(t("common.trackingIsNotEnabledFor"), "danger");
  });

  it("asks again with the new count when the page changed between the confirmation and the deletion", async () => {
    const store = useKnowledgePagesStore();
    store.setListActive(true);
    store.showPage("page-1");
    await eventually(() => expect(store.openPage?.id).toBe("page-1"));
    // An Agent saves an eighth version after the first confirmation: the first deletion is refused, the count is read
    // again, and the second confirmation names 8.
    let counts = 0;
    let deletions = 0;
    harness.setResponder((request) => {
      if (request.url.pathname.endsWith("/version-count"))
        return { outcome: "knowledge_page_version_count", pageId: "page-1", versionCount: counts++ === 0 ? 7 : 8 };
      if (request.method === "DELETE" && deletions++ === 0)
        return jsonResponse({ code: "knowledge_page_changed", error: "The Knowledge page changed." }, 409);
      return responder(request);
    });

    await store.deleteOpenPage();

    expect(mocks.confirmAction).toHaveBeenCalledTimes(2);
    expect(mocks.confirmAction).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: `${t("knowledge.knowledgePageChangedBeforeDeletion")} ${t("knowledge.knowledgePageWillBeDeleted", { title: named, versionCount: 8 })}`,
      }),
    );
    expect(
      harness.calls
        .filter((call) => call.method === "DELETE")
        .map((call) => (call.body as { expectedVersionCount: number }).expectedVersionCount),
    ).toEqual([7, 8]);
    expect(store.openPageId).toBeNull();
  });

  it("keeps the page open and explains a refused deletion", async () => {
    const store = useKnowledgePagesStore();
    // The page record comes from the page list only.
    store.setListActive(true);
    store.showPage("page-1");
    await eventually(() => expect(store.openPage?.id).toBe("page-1"));
    harness.setResponder((request) =>
      request.method === "DELETE"
        ? jsonResponse({ code: "knowledge_page_default", error: "A default Knowledge page cannot be deleted." }, 409)
        : responder(request),
    );

    await store.deleteOpenPage();

    expect(store.openPageId).toBe("page-1");
    expect(mocks.showToast).toHaveBeenCalledWith(t("format.defaultKnowledgePagesCannotBeDeleted"), "danger");
  });
});

describe("Knowledge pages store: opening a page asked for from outside the list", () => {
  const section = { index: 0, heading: "Build", headingUnique: true, version: 2 };
  let listed: (typeof page)[] = [];
  let failList = false;

  beforeEach(() => {
    listed = [page];
    failList = false;
    harness.setResponder((request) => {
      if (request.url.pathname !== "/api/knowledge-pages") return responder(request);
      return failList ? jsonResponse({ error: "boom" }, 500) : { outcome: "knowledge_pages", items: listed };
    });
  });

  async function onPagesTab() {
    const store = useKnowledgePagesStore();
    store.setListActive(true);
    await eventually(() => expect(store.pagesLoaded).toBe(true));
    return store;
  }

  it("reads the list again before opening, then gives the section once", async () => {
    const store = await onPagesTab();
    const reads = harness.count("/api/knowledge-pages");
    // Moved since the list on screen was read.
    listed = [
      { ...page, version: 3, sections: [{ heading: "New", content: "n", sourceSessionIds: [] }, ...page.sections] },
    ];
    store.openFromSearch("page-1", section);
    store.openPageId = "page-1";
    await eventually(() => expect(store.sectionTarget).toEqual({ index: 1 }));
    expect(harness.count("/api/knowledge-pages")).toBe(reads + 1);
    expect(mocks.showToast).not.toHaveBeenCalled();
    store.closePage();
    await eventually(() => expect(store.sectionTarget).toBeNull());
  });

  it("opens at the top, and says so only when a section could not be found", async () => {
    const store = await onPagesTab();
    store.openFromSearch("page-1", { ...section, heading: "Renamed" });
    store.openPageId = "page-1";
    await eventually(() => expect(store.sectionTarget).toEqual({ index: null }));
    expect(mocks.showToast).toHaveBeenCalledExactlyOnceWith(t("format.knowledgePageSectionMoved"));
    mocks.showToast.mockClear();
    // The page's own row, with the page already open.
    const before = store.sectionTarget;
    store.openFromSearch("page-1");
    await eventually(() => expect(store.sectionTarget).not.toBe(before));
    expect(store.sectionTarget).toEqual({ index: null });
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("closes and reports a page that is gone, judged on a fresh read and not on the list on screen", async () => {
    const store = await onPagesTab();
    listed = [];
    store.openFromSearch("page-1", section);
    store.openPageId = "page-1";
    await eventually(() => expect(store.openPageId).toBeNull());
    expect(mocks.showToast).toHaveBeenCalledExactlyOnceWith(t("format.knowledgePageGone"), "danger");
    expect(store.sectionTarget).toBeNull();
  });

  it("takes a skipped read for a gone page: the project stopped being tracked", async () => {
    harness.setResponder((request) =>
      request.url.searchParams.get("projectRoot") === "/projects/a"
        ? { outcome: "skipped", reason: "paused" }
        : responder(request),
    );
    const store = useKnowledgePagesStore();
    store.setListActive(true, "/projects/a");
    store.openFromSearch("page-1", section);
    store.openPageId = "page-1";
    await eventually(() => expect(store.openPageId).toBeNull());
    expect(mocks.showToast).toHaveBeenCalledExactlyOnceWith(t("format.knowledgePageGone"), "danger");
  });

  it("reports a link to a page that the list does not have", async () => {
    const store = useKnowledgePagesStore();
    // A link: the address sets the page before the list is read.
    store.openPageId = "page-9";
    store.setListActive(true);
    await eventually(() => expect(store.openPageId).toBeNull());
    expect(mocks.showToast).toHaveBeenCalledExactlyOnceWith(t("format.knowledgePageNotListed"), "danger");
  });

  it("waits for the project filter before judging a link", async () => {
    const store = useKnowledgePagesStore();
    store.setScopeReady(false);
    store.openPageId = "page-1";
    store.setListActive(true);
    await eventually(() => expect(store.pagesLoaded).toBe(true));
    expect(mocks.showToast).not.toHaveBeenCalled();
    listed = [];
    store.setListActive(true, "/projects/other");
    store.setScopeReady(true);
    await eventually(() => expect(store.openPageId).toBeNull());
    expect(mocks.showToast).toHaveBeenCalledExactlyOnceWith(t("format.knowledgePageNotListed"), "danger");
  });

  it("reads nothing again for a row of the list, and says nothing about a page when the read fails", async () => {
    const store = await onPagesTab();
    const reads = harness.count("/api/knowledge-pages");
    store.showPage("page-1");
    await eventually(() => expect(store.versions).toHaveLength(1));
    expect(harness.count("/api/knowledge-pages")).toBe(reads);

    store.closePage();
    failList = true;
    store.openFromSearch("page-1", section);
    store.openPageId = "page-1";
    await eventually(() => expect(harness.count("/api/knowledge-pages")).toBeGreaterThan(reads));
    await eventually(() => expect(store.pagesError).not.toBe(""));
    expect(store.openPageId).toBe("page-1");
    expect(store.sectionTarget).toBeNull();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("waits for the read that took the place of its own, right after an answer too", async () => {
    const store = await onPagesTab();
    const before = harness.count("/api/knowledge-pages");
    let answer = (): void => undefined;
    harness.setResponder(async (request) => {
      if (request.url.pathname !== "/api/knowledge-pages") return responder(request);
      await new Promise<void>((resolve, reject) => {
        answer = resolve;
        request.signal?.addEventListener("abort", () => reject(request.signal!.reason as Error));
      });
      return { outcome: "knowledge_pages", items: [] };
    });
    store.openFromSearch("page-1", section);
    store.openPageId = "page-1";
    await eventually(() => expect(harness.count("/api/knowledge-pages")).toBe(before + 1));
    store.reload().catch(() => undefined);
    await eventually(() => expect(harness.count("/api/knowledge-pages")).toBe(before + 2));
    await letPass(20, "the page would have been closed before its list is read");
    expect(store.openPageId).toBe("page-1");
    answer();
    await eventually(() => expect(store.openPageId).toBeNull());
    expect(mocks.showToast).toHaveBeenCalledExactlyOnceWith(t("format.knowledgePageGone"), "danger");
  });

  it("answers from a read begun after it was asked, though a write comes during every read", async () => {
    const store = await onPagesTab();
    listed = [];
    writesDuringEveryRead(() => ({ outcome: "knowledge_pages", items: listed }));
    store.openFromSearch("page-1", section);
    store.openPageId = "page-1";
    await eventually(() => expect(store.openPageId).toBeNull());
    expect(mocks.showToast).toHaveBeenCalledExactlyOnceWith(t("format.knowledgePageGone"), "danger");
  });

  it("stops and says so when no read has ended after 20 seconds, each cancelled for another", async () => {
    const store = await onPagesTab();
    harness.setResponder(
      ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason as Error))),
    );
    vi.useFakeTimers();
    try {
      store.openFromSearch("page-1", section);
      store.openPageId = "page-1";
      for (let second = 0; second < 19; second += 1) {
        await vi.advanceTimersByTimeAsync(1_000);
        store.reload().catch(() => undefined);
      }
      expect(mocks.showToast).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(mocks.showToast).toHaveBeenCalledExactlyOnceWith(t("format.knowledgePageUnchecked"), "danger");
      expect(store.openPageId).toBe("page-1");
    } finally {
      vi.useRealTimers();
    }
  });

  /** An Agent that goes on writing: the server announces a change while each read of the list is on its way. */
  function writesDuringEveryRead(answer: () => unknown): void {
    harness.setResponder(async (request) => {
      if (request.url.pathname !== "/api/knowledge-pages") return responder(request);
      await letPass(1, "the read is under way when the change is announced");
      void refresh({ key: queryKeys.knowledge.pages });
      await letPass(1, "the read is under way when the change is announced");
      return answer();
    });
  }
});
