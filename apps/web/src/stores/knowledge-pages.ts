import { useMutation, useQuery, useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type {
  KnowledgePageListResult,
  KnowledgePageVersionListResult,
  KnowledgePageVersionRecord,
  KnowledgePageVersionResult,
  KnowledgePageVersionSummary,
  RequestKnowledgePageUpdateInput,
  UpdateKnowledgePageInput,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useCursorPages, type CursorPage } from "../composables/useCursorPages";
import { confirmAction } from "../composables/useConfirm";
import { useToast } from "../composables/useToast";
import { errorMessage } from "../utils/format";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export const useKnowledgePagesStore = defineStore("knowledge-pages", () => {
  const queryCache = useQueryCache();

  const listEnabled = ref(false);
  const projectRoot = ref<string | undefined>();
  const openPageId = ref<string | null>(null);
  /** The version shown in place of the current one, by ID; null shows the current version. */
  const shownVersionId = ref<string | null>(null);
  const comparing = ref(false);

  const listQuery = useQuery<KnowledgePageListResult>({
    key: () => [...queryKeys.knowledge.pages, projectRoot.value ?? ""],
    enabled: listEnabled,
    query: ({ signal }) => useApi().client.listKnowledgePages(projectRoot.value, signal),
  });
  // The version list carries summaries only; the page record (and its freshness) comes from the page list.
  const versionsQuery = useQuery<KnowledgePageVersionListResult>({
    key: () => [...queryKeys.knowledge.pageVersions, openPageId.value ?? ""],
    enabled: () => Boolean(openPageId.value),
    query: ({ signal }) => useApi().client.listKnowledgePageVersions(openPageId.value!, {}, signal),
  });
  const firstVersionPage = computed<CursorPage<KnowledgePageVersionSummary> | undefined>(() => {
    const result = versionsQuery.data.value;
    return result?.outcome === "knowledge_page_version_list"
      ? { items: result.versions, completeness: result.completeness }
      : undefined;
  });
  const olderVersions = useCursorPages<KnowledgePageVersionSummary>({
    key: () => [...queryKeys.knowledge.pageVersions, openPageId.value ?? ""],
    firstPage: () => firstVersionPage.value,
    loadPage: async (cursor, signal) => {
      const result = await useApi().client.listKnowledgePageVersions(openPageId.value!, { cursor }, signal);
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
  const openPage = computed(() => pages.value.find((page) => page.id === openPageId.value) ?? null);
  const versions = computed(() => [...(firstVersionPage.value?.items ?? []), ...olderVersions.more.value]);
  const versionCount = computed(() =>
    versionsQuery.data.value?.outcome === "knowledge_page_version_list"
      ? (versionsQuery.data.value.versionCount ?? 0)
      : 0,
  );
  const currentVersionId = computed(
    () => versions.value.find((version) => version.version === openPage.value?.version)?.id,
  );
  // Every version shown, the current one included, is one read by ID, so its label, text and sources are one snapshot.
  const displayedVersionId = computed(() => shownVersionId.value ?? currentVersionId.value);
  const displayedQuery = useQuery<KnowledgePageVersionResult>({
    key: () => [...queryKeys.knowledge.pageVersion, openPageId.value ?? "", displayedVersionId.value ?? ""],
    enabled: () => Boolean(openPageId.value && displayedVersionId.value),
    query: ({ signal }) =>
      useApi().client.getKnowledgePageVersion(openPageId.value!, displayedVersionId.value!, signal),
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
  const shownVersionLoading = computed(() => shownVersionId.value !== null && displayedQuery.isLoading.value);
  const shownVersionUnavailable = computed(
    () =>
      shownVersionId.value !== null &&
      !displayedQuery.isLoading.value &&
      (Boolean(displayedQuery.error.value) || displayedQuery.data.value?.outcome !== "knowledge_page_version"),
  );
  const sources = computed(() => displayed.value?.sources ?? []);
  const previousSummary = computed(() => {
    const current =
      shownVersionId.value === null
        ? (openPage.value?.version ?? 0)
        : (versions.value.find((version) => version.id === shownVersionId.value)?.version ?? 0);
    return versions.value
      .filter((version) => version.version < current)
      .sort((left, right) => right.version - left.version)[0];
  });
  const previousQuery = useQuery<KnowledgePageVersionResult>({
    key: () => [...queryKeys.knowledge.pageVersion, openPageId.value ?? "", previousSummary.value?.id ?? ""],
    enabled: () => Boolean(comparing.value && openPageId.value && previousSummary.value),
    query: ({ signal }) =>
      useApi().client.getKnowledgePageVersion(openPageId.value!, previousSummary.value!.id, signal),
  });
  const previousVersionLoading = computed(() => comparing.value && previousQuery.isLoading.value);
  const previousVersion = computed(() =>
    previousQuery.data.value?.outcome === "knowledge_page_version" &&
    previousQuery.data.value.version.id === previousSummary.value?.id
      ? previousQuery.data.value.version
      : undefined,
  );
  const versionsLoading = computed(() => versionsQuery.isLoading.value);
  const versionsError = computed(() =>
    versionsQuery.error.value ? errorMessage(versionsQuery.error.value, t("knowledge.couldNotLoadKnowledgePage")) : "",
  );

  async function invalidatePages(): Promise<void> {
    // A superseded background refresh must not report a committed save as failed.
    await Promise.allSettled([
      queryCache.invalidateQueries({ key: queryKeys.attention.list }),
      queryCache.invalidateQueries({ key: queryKeys.knowledge.pages }),
      queryCache.invalidateQueries({ key: queryKeys.knowledge.pageVersions }),
    ]);
  }

  const requestMutation = useMutation({
    mutation: (input: RequestKnowledgePageUpdateInput) => useApi().client.requestKnowledgePageUpdate(input),
    onSuccess: invalidatePages,
  });
  const updateMutation = useMutation({
    mutation: (input: UpdateKnowledgePageInput) => useApi().client.updateKnowledgePage(input),
    onSuccess: invalidatePages,
  });
  const deleteMutation = useMutation({
    mutation: (pageId: string) => useApi().client.deleteKnowledgePage(pageId),
    onSuccess: invalidatePages,
  });

  function setListActive(active: boolean, root?: string): void {
    listEnabled.value = active;
    projectRoot.value = root;
  }

  async function reload(): Promise<void> {
    await listQuery.refetch(true);
  }

  function showPage(pageId: string): void {
    openPageId.value = pageId;
  }

  function closePage(): void {
    openPageId.value = null;
  }

  function showVersion(versionId: string | null): void {
    shownVersionId.value = versionId === currentVersionId.value ? null : versionId;
  }

  /** The newest stored version in full: the first summary's ID, then that version by ID. */
  async function loadLatestPage(pageId: string): Promise<KnowledgePageVersionRecord | null> {
    const api = useApi().client;
    const listed = await api.listKnowledgePageVersions(pageId);
    const newest = listed.outcome === "knowledge_page_version_list" ? listed.versions[0] : undefined;
    if (!newest) return null;
    const read = await api.getKnowledgePageVersion(pageId, newest.id);
    return read.outcome === "knowledge_page_version" ? read.version : null;
  }

  function requestUpdate(input: RequestKnowledgePageUpdateInput) {
    return requestMutation.mutateAsync(input);
  }

  function updatePage(input: UpdateKnowledgePageInput) {
    return updateMutation.mutateAsync(input);
  }

  async function deleteOpenPage(): Promise<void> {
    const page = openPage.value;
    if (!page) return;
    const confirmed = await confirmAction({
      title: t("knowledge.deleteThisKnowledgePage"),
      message: t("knowledge.knowledgePageWillBeDeleted", { title: page.title, versionCount: versionCount.value }),
      confirmLabel: t("knowledge.deleteKnowledgePage"),
      danger: true,
    });
    if (!confirmed) return;
    const { showToast } = useToast();
    try {
      const result = await deleteMutation.mutateAsync(page.id);
      if (result.outcome !== "knowledge_page_deleted") {
        showToast(result.reason, "danger");
        return;
      }
      closePage();
      showToast(t("knowledge.knowledgePageDeleted", { title: page.title }), "success");
    } catch (error) {
      showToast(errorMessage(error, t("knowledge.couldNotDeleteTheKnowledgePage")), "danger");
    }
  }

  // A current version read that is no longer current means the page list is behind: read it again.
  watch(displayed, (result) => {
    if (result && shownVersionId.value === null && !result.isCurrent)
      void queryCache.invalidateQueries({ key: queryKeys.knowledge.pages });
  });

  watch(openPageId, () => {
    shownVersionId.value = null;
  });

  watch([openPageId, shownVersionId], () => {
    comparing.value = false;
  });

  return {
    listEnabled,
    openPageId,
    shownVersionId,
    comparing,
    pages,
    pagesLoading,
    pagesLoaded,
    pagesError,
    newDataCount,
    openPage,
    versions,
    hasOlderVersions: olderVersions.hasMore,
    olderVersionsLoading: olderVersions.loading,
    olderVersionsError: olderVersions.error,
    loadOlderVersions: olderVersions.loadMore,
    sources,
    versionCount,
    shownVersion,
    shownVersionLoading,
    shownVersionUnavailable,
    previousSummary,
    previousVersion,
    previousVersionLoading,
    versionsLoading,
    versionsError,
    setListActive,
    reload,
    showPage,
    closePage,
    showVersion,
    requestUpdate,
    loadLatestPage,
    updatePage,
    deleteOpenPage,
  };
});
