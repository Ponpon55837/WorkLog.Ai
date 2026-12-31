import { useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type {
  CountedPage,
  KnowledgePageListResult,
  KnowledgePageRecord,
  KnowledgePageVersionListResult,
  KnowledgePageVersionRecord,
  KnowledgePageVersionResult,
  KnowledgePageVersionSummary,
  RequestKnowledgePageUpdateInput,
  UpdateKnowledgePageInput,
} from "@work-intelligence/core";
import { ApiError } from "../api/client";
import { useApi } from "../composables/useApi";
import { useCursorPages } from "../composables/useCursorPages";
import { confirmAction } from "../composables/useConfirm";
import { markedName } from "../utils/record-mark";
import { useToast } from "../composables/useToast";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage, withRewriteNote } from "../utils/format";
import { locateKnowledgePageSection, type KnowledgePageSectionTarget } from "../utils/knowledge-page-location";
import { rereadAfter, useWrite } from "./api-write";
import { newest, placeAnswer } from "./cached-records";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

/** Ten times the slowest read of any list measured, 1.9 s with 100,000 Sessions while something was written every 300 ms. */
const ARRIVAL_WAIT_MS = 20_000;

/** A page asked for from outside the list (a link, the command menu), judged once the list has been read again. */
interface PageArrival {
  pageId: string;
  fromSearch: boolean;
  section?: KnowledgePageSectionTarget;
}

export const useKnowledgePagesStore = defineStore("knowledge-pages", () => {
  const queryCache = useQueryCache();

  const listEnabled = ref(false);
  const projectRoot = ref<string | undefined>();
  const openPageId = ref<string | null>(null);
  /** Why the page that was asked for is not open; the list takes it and shows nothing in its place. */
  const unopened = ref("");
  /** The page a wide screen shows beside the list before one is chosen; the address does not name it. */
  const previewPageId = ref<string | null>(null);
  /** The page being read: the chosen one, else the preview. */
  const readingPageId = computed(() => openPageId.value ?? previewPageId.value);
  /** The version shown in place of the current one, by ID; null shows the current version. */
  const shownVersionId = ref<string | null>(null);
  const comparing = ref(false);
  /** False while the project filter cannot be told yet, so the list may still be read for the wrong scope. */
  const scopeReady = ref(true);
  const arrival = ref<PageArrival | null>(null);
  /** Where the panel should open, taken once; a null index is the top of the page. */
  const sectionTarget = ref<{ index: number | null } | null>(null);
  /** The page last picked from the list on screen, which needs no second look. */
  let pickedFromList: string | null = null;

  const listQuery = useQuery<KnowledgePageListResult>({
    key: () => [...queryKeys.knowledge.pages, projectRoot.value ?? ""],
    enabled: listEnabled,
    query: ({ signal }) => useApi().client.listKnowledgePages(projectRoot.value, signal),
  });
  // The version list carries summaries only; the page record (and its freshness) comes from the page list.
  const versionsQuery = useQuery<KnowledgePageVersionListResult>({
    key: () => [...queryKeys.knowledge.pageVersions, readingPageId.value ?? ""],
    enabled: () => Boolean(readingPageId.value),
    query: ({ signal }) => useApi().client.listKnowledgePageVersions(readingPageId.value!, {}, signal),
  });
  const firstVersionPage = computed<CountedPage<KnowledgePageVersionSummary> | undefined>(() => {
    const result = versionsQuery.data.value;
    return result?.outcome === "knowledge_page_version_list"
      ? { items: result.versions, completeness: result.completeness, total: result.total }
      : undefined;
  });
  const olderVersions = useCursorPages<KnowledgePageVersionSummary, CountedPage<KnowledgePageVersionSummary>>({
    key: () => [...queryKeys.knowledge.pageVersions, readingPageId.value ?? ""],
    firstPage: () => firstVersionPage.value,
    loadPage: async (cursor, signal) => {
      const result = await useApi().client.listKnowledgePageVersions(readingPageId.value!, { cursor }, signal);
      if (result.outcome === "knowledge_page_version_list")
        return { items: result.versions, completeness: result.completeness };
      return { message: result.reason ?? t("knowledge.couldNotLoadKnowledgePage") };
    },
    failureMessage: () => t("knowledge.couldNotLoadKnowledgePage"),
  });

  const pages = computed(() => (listQuery.data.value?.outcome === "knowledge_pages" ? listQuery.data.value.items : []));
  const pagesLoading = computed(() => listQuery.isLoading.value);
  const pagesLoaded = computed(() => listQuery.data.value !== undefined);
  const pagesError = computed(() => {
    if (listQuery.error.value) return errorMessage(listQuery.error.value, t("knowledge.couldNotLoadKnowledgePages"));
    const result = listQuery.data.value;
    return result?.outcome === "skipped" ? (result.reason ?? t("common.trackingIsNotEnabledFor")) : "";
  });
  const newDataCount = computed(() => pages.value.filter((page) => page.status === "has_new_data").length);
  const openPage = computed(() => pages.value.find((page) => page.id === readingPageId.value) ?? null);
  const versions = olderVersions.items;
  const versionsTotal = computed(() => olderVersions.first.value?.total);
  const currentVersionId = computed(
    () => versions.value.find((version) => version.version === openPage.value?.version)?.id,
  );
  // Every version shown, the current one included, is one read by ID, so its label, text and sources are one snapshot.
  const displayedVersionId = computed(() => shownVersionId.value ?? currentVersionId.value);
  const displayedQuery = useQuery<KnowledgePageVersionResult>({
    key: () => [...queryKeys.knowledge.pageVersion, readingPageId.value ?? "", displayedVersionId.value ?? ""],
    enabled: () => Boolean(readingPageId.value && displayedVersionId.value),
    query: ({ signal }) =>
      useApi().client.getKnowledgePageVersion(readingPageId.value!, displayedVersionId.value!, signal),
  });
  const displayed = computed(() =>
    displayedQuery.data.value?.outcome === "knowledge_page_version" ? displayedQuery.data.value : undefined,
  );
  /** The historical version shown, or undefined while it loads or when it could not be read. */
  const shownVersion = computed<KnowledgePageVersionRecord | undefined>(() =>
    shownVersionId.value !== null && displayed.value?.version.id === shownVersionId.value
      ? displayed.value.version
      : undefined,
  );
  // The three below are the first read only: a background one must not put a placeholder over what is being read.
  const shownVersionLoading = computed(
    () => shownVersionId.value !== null && displayedQuery.isLoading.value && displayedQuery.data.value === undefined,
  );
  const shownVersionUnavailable = computed(
    () =>
      shownVersionId.value !== null &&
      !displayedQuery.isLoading.value &&
      (Boolean(displayedQuery.error.value) || displayedQuery.data.value?.outcome !== "knowledge_page_version"),
  );
  const sources = computed(() => displayed.value?.sources ?? []);
  // The version before the shown one comes with the shown version's own read: the loaded list may not hold it (the
  // oldest loaded version, or a version from "load older" after the first page was read again).
  const previousVersionId = computed(() =>
    displayed.value?.version.id === displayedVersionId.value ? displayed.value?.previousVersionId : undefined,
  );
  const previousQuery = useQuery<KnowledgePageVersionResult>({
    key: () => [...queryKeys.knowledge.pageVersion, readingPageId.value ?? "", previousVersionId.value ?? ""],
    enabled: () => Boolean(comparing.value && readingPageId.value && previousVersionId.value),
    query: ({ signal }) =>
      useApi().client.getKnowledgePageVersion(readingPageId.value!, previousVersionId.value!, signal),
  });
  const previousVersionLoading = computed(
    () => comparing.value && previousQuery.isLoading.value && previousQuery.data.value === undefined,
  );
  const previousVersion = computed(() =>
    previousQuery.data.value?.outcome === "knowledge_page_version" &&
    previousQuery.data.value.version.id === previousVersionId.value
      ? previousQuery.data.value.version
      : undefined,
  );
  const versionsLoading = computed(() => versionsQuery.isLoading.value && versionsQuery.data.value === undefined);
  const versionsError = computed(() =>
    versionsQuery.error.value ? errorMessage(versionsQuery.error.value, t("knowledge.couldNotLoadKnowledgePage")) : "",
  );

  /** A page the list does not hold yet, as one just asked for, comes with the re-read. */
  function placePage(saved: KnowledgePageRecord): void {
    placeAnswer<KnowledgePageListResult>(queryCache, { key: queryKeys.knowledge.pages }, (shown) =>
      shown.outcome === "knowledge_pages"
        ? {
            ...shown,
            items: shown.items.map((page) =>
              page.id === saved.id ? newest(page, saved, ({ version }) => version) : page,
            ),
          }
        : shown,
    );
  }

  const requestMutation = useWrite("requestKnowledgePageUpdate", {
    send: (write, input: RequestKnowledgePageUpdateInput) => write(input),
    place: (result) => {
      if (result.outcome === "knowledge_page_update_requested") placePage(result.page);
    },
    background: true,
  });
  const updateMutation = useWrite("updateKnowledgePage", {
    send: (write, input: UpdateKnowledgePageInput) => write(input),
    place: (result) => {
      if (result.outcome === "knowledge_page_updated") placePage(result.page);
    },
  });
  const deleteMutation = useWrite("deleteKnowledgePage", {
    send: (write, input: { pageId: string; expectedVersionCount: number }) =>
      write(input.pageId, input.expectedVersionCount),
  });

  function setListActive(active: boolean, root?: string): void {
    listEnabled.value = active;
    projectRoot.value = root;
  }

  async function reload(): Promise<void> {
    await listQuery.refetch(true);
  }

  function setScopeReady(ready: boolean): void {
    scopeReady.value = ready;
  }

  function showPage(pageId: string): void {
    pickedFromList = pageId;
    openPageId.value = pageId;
  }

  function closePage(): void {
    openPageId.value = null;
  }

  function previewPage(pageId: string | null): void {
    previewPageId.value = pageId;
  }

  /** The command menu picked this page; the caller changes the address. */
  function openFromSearch(pageId: string, section?: KnowledgePageSectionTarget): void {
    arrival.value = { pageId, fromSearch: true, ...(section ? { section } : {}) };
  }

  /**
   * Reads the list again; false when that has not ended in time. Every read begun meanwhile takes the place of the one
   * before, so the list is idle only once a read begun after this call has ended, whatever is asked for after it.
   */
  async function listReadAgain(): Promise<boolean> {
    void listQuery.refetch();
    let stop = (): void => undefined;
    let late: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<boolean>((resolve) => {
      stop = watch(listQuery.asyncStatus, (status) => status === "idle" && resolve(true), { flush: "sync" });
      late = setTimeout(resolve, ARRIVAL_WAIT_MS, false);
    });
    const inTime = await ended;
    stop();
    clearTimeout(late);
    return inTime;
  }

  /** Reads the list again, then says where the page asked for opens, or that it is not there. */
  async function settleArrival(): Promise<void> {
    const wanted = arrival.value;
    if (!wanted || !listEnabled.value || !scopeReady.value || openPageId.value !== wanted.pageId) return;
    const root = projectRoot.value;
    const read = await listReadAgain();
    const moved = openPageId.value !== wanted.pageId || projectRoot.value !== root || !listEnabled.value;
    if (arrival.value !== wanted || moved) return;
    arrival.value = null;
    const { showToast } = useToast();
    if (!read) return showToast(t("format.knowledgePageUnchecked"), "danger");
    const state = listQuery.state.value;
    // A failed read says nothing about the page; the list shows the failure itself.
    if (state.status !== "success") return;
    // A skipped read is an answer: the project has stopped being tracked, so it lists no page.
    const page =
      state.data.outcome === "knowledge_pages" ? state.data.items.find((item) => item.id === wanted.pageId) : undefined;
    if (!page) {
      const reason = t(wanted.fromSearch ? "format.knowledgePageGone" : "format.knowledgePageNotListed");
      unopened.value = reason;
      closePage();
      showToast(reason, "danger");
      return;
    }
    if (!wanted.fromSearch) return;
    shownVersionId.value = null;
    comparing.value = false;
    const index = wanted.section ? locateKnowledgePageSection(page, wanted.section) : null;
    sectionTarget.value = { index };
    if (wanted.section && index === null) showToast(t("format.knowledgePageSectionMoved"));
  }

  function showVersion(versionId: string | null): void {
    shownVersionId.value = versionId === currentVersionId.value ? null : versionId;
  }

  /** The newest stored version in full: the first summary's ID, then that version by ID. */
  async function loadLatestPage(pageId: string): Promise<KnowledgePageVersionRecord | null> {
    const api = useApi().client;
    const listed = await api.listKnowledgePageVersions(pageId, { limit: 1 });
    const newest = listed.outcome === "knowledge_page_version_list" ? listed.versions[0] : undefined;
    if (!newest) return null;
    const read = await api.getKnowledgePageVersion(pageId, newest.id);
    return read.outcome === "knowledge_page_version" ? read.version : null;
  }

  function readVersion(pageId: string, versionId: string): Promise<KnowledgePageVersionResult> {
    return useApi().client.getKnowledgePageVersion(pageId, versionId);
  }

  function requestUpdate(input: RequestKnowledgePageUpdateInput) {
    return requestMutation.mutateAsync(input);
  }

  function updatePage(input: UpdateKnowledgePageInput) {
    return updateMutation.mutateAsync(input);
  }

  /**
   * The confirmation names how many versions go: counted when asked, as the count grows with the page's history. The
   * deletion carries that number and the server checks it in the deletion's transaction; when the page gained or lost
   * versions in between, nothing is deleted and the person confirms again with the new number.
   */
  async function deleteOpenPage(): Promise<void> {
    const page = openPage.value;
    if (!page) return;
    const { showToast } = useToast();
    for (let changed = false; ; changed = true) {
      const counted = await useApi()
        .client.countKnowledgePageVersions(page.id)
        .catch((error: unknown) => {
          showToast(errorMessage(error, t("knowledge.couldNotDeleteTheKnowledgePage")), "danger");
          return undefined;
        });
      if (!counted) return;
      if (counted.outcome === "not_found") {
        await pageGone();
        return;
      }
      if (counted.outcome !== "knowledge_page_version_count") {
        showToast(t("common.trackingIsNotEnabledFor"), "danger");
        return;
      }
      const confirmed = await confirmAction({
        title: t("knowledge.deleteThisKnowledgePage"),
        message: [
          ...(changed ? [t("knowledge.knowledgePageChangedBeforeDeletion")] : []),
          t("knowledge.knowledgePageWillBeDeleted", {
            title: markedName(page.title, { time: page.createdAt }),
            versionCount: counted.versionCount,
          }),
        ].join(" "),
        confirmLabel: t("knowledge.deleteKnowledgePage"),
        danger: true,
      });
      if (!confirmed) return;
      try {
        const result = await deleteMutation.mutateAsync({
          pageId: page.id,
          expectedVersionCount: counted.versionCount,
        });
        if (result.outcome !== "knowledge_page_deleted") {
          showToast(t("common.trackingIsNotEnabledFor"), "danger");
          return;
        }
        closePage();
        const message = t("knowledge.knowledgePageDeleted", { title: page.title });
        showToast(withRewriteNote(message, result.fileRewritten), "success", undefined, {
          persist: !result.fileRewritten,
        });
        return;
      } catch (error) {
        const code = error instanceof ApiError ? error.code : undefined;
        if (code === "knowledge_page_changed") continue;
        if (code === "knowledge_page_not_found") {
          await pageGone();
          return;
        }
        showToast(errorMessage(error, t("knowledge.couldNotDeleteTheKnowledgePage")), "danger");
        return;
      }
    }
  }

  /** The open page no longer exists (deleted elsewhere): say so, close it and read the list again. */
  async function pageGone(): Promise<void> {
    unopened.value = t("format.knowledgePageNotFoundRefresh");
    useToast().showToast(unopened.value, "danger");
    closePage();
    await rereadAfter(queryCache, "deleteKnowledgePage");
  }

  // A current version read that is no longer current means the page list is behind: read it again.
  watch(displayed, (result) => {
    if (result && shownVersionId.value === null && !result.isCurrent)
      void queryCache.invalidateQueries({ key: queryKeys.knowledge.pages });
  });

  watch(readingPageId, () => {
    shownVersionId.value = null;
    sectionTarget.value = null;
  });

  watch(openPageId, (pageId) => {
    if (pageId && pageId !== pickedFromList && arrival.value?.pageId !== pageId)
      arrival.value = { pageId, fromSearch: false };
    pickedFromList = null;
  });

  watch([arrival, openPageId, listEnabled, projectRoot, scopeReady], () => void settleArrival());

  watch([readingPageId, shownVersionId], () => {
    comparing.value = false;
  });

  return {
    listEnabled,
    openPageId,
    unopened,
    shownVersionId,
    comparing,
    sectionTarget,
    pages,
    pagesLoading,
    pagesLoaded,
    pagesError,
    newDataCount,
    openPage,
    versions,
    currentVersionId,
    versionsTotal,
    hasOlderVersions: olderVersions.hasMore,
    olderVersionsLoading: olderVersions.loading,
    olderVersionsError: olderVersions.error,
    loadOlderVersions: olderVersions.loadMore,
    sources,
    shownVersion,
    shownVersionLoading,
    shownVersionUnavailable,
    previousVersionId,
    previousVersion,
    previousVersionLoading,
    versionsLoading,
    versionsError,
    setListActive,
    setScopeReady,
    reload,
    showPage,
    closePage,
    previewPage,
    openFromSearch,
    showVersion,
    requestUpdate,
    loadLatestPage,
    readVersion,
    updatePage,
    deleteOpenPage,
  };
});
