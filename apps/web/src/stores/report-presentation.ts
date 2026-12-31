import { useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, nextTick, ref, watch } from "vue";
import {
  emptyReportPresentation,
  type ReportPresentation,
  type ReportPresentationHistoryEntry,
  type ReportPresentationHistoryResult,
  type ReportPresentationState,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { nextCursorOf } from "../composables/useCursorPages";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { useWrite } from "./api-write";
import { newest, placeAnswer } from "./cached-records";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export const useReportPresentationStore = defineStore("report-presentation", () => {
  const cache = useQueryCache();
  const summaryId = ref("");
  const historyCursor = ref<string | undefined>();
  const historyPageCursor = ref("");
  const historyExtra = ref<ReportPresentationHistoryEntry[]>([]);
  const historyLoadingMore = ref(false);
  const historyError = ref("");
  const historyGeneration = ref(0);
  const query = useQuery<ReportPresentation>({
    key: () => [...queryKeys.reportPresentation, summaryId.value],
    enabled: computed(() => Boolean(summaryId.value)),
    query: ({ signal }) => useApi().client.getReportPresentation(summaryId.value, signal),
  });
  const historyPageQuery = useQuery<ReportPresentationHistoryResult>({
    key: () => [...queryKeys.reportPresentation, summaryId.value, "history", historyPageCursor.value],
    enabled: false,
    query: ({ signal }) =>
      useApi().client.listReportPresentationHistory(
        { summaryId: summaryId.value, cursor: historyPageCursor.value },
        signal,
      ),
  });
  const mutation = useWrite("updateReportPresentation", {
    send: (write, input: { summaryId: string; expectedRevision: number; state: ReportPresentationState }) =>
      write(input),
    place: (saved, input) =>
      placeAnswer<ReportPresentation>(
        cache,
        { key: [...queryKeys.reportPresentation, input.summaryId], exact: true },
        (shown) => newest(shown, saved, ({ revision }) => revision),
      ),
  });
  const data = computed(() =>
    !query.error.value && query.data.value?.summaryId === summaryId.value ? query.data.value : null,
  );
  const state = computed(() => data.value?.state ?? emptyReportPresentation());
  const history = computed(() => (data.value ? [...data.value.history.items, ...historyExtra.value] : []));
  /** Every revision, as counted with the first page. */
  const historyTotal = computed(() => data.value?.history.total);
  const historyHasMore = computed(() => Boolean(historyCursor.value));
  const loading = computed(() => query.isLoading.value);
  const saving = computed(() => mutation.isLoading.value);
  const error = computed(() => (query.error.value ? errorMessage(query.error.value, t("presentation.failed")) : ""));
  // Older revisions already loaded stay until there is a new revision: a refetch of the same one changes none of them.
  watch(
    () => data.value && `${data.value.summaryId}:${data.value.revision}`,
    () => {
      historyGeneration.value += 1;
      historyExtra.value = [];
      historyLoadingMore.value = false;
      historyError.value = "";
      historyCursor.value = nextCursorOf(data.value?.history.completeness);
    },
  );

  function setSummary(id: string): void {
    summaryId.value = id;
  }
  async function reload(): Promise<void> {
    try {
      await query.refetch(true);
    } catch {
      // The query keeps the error and the view renders it.
    }
  }
  async function read(id: string): Promise<ReportPresentation> {
    return useApi().client.getReportPresentation(id);
  }
  async function save(input: {
    summaryId: string;
    expectedRevision: number;
    state: ReportPresentationState;
  }): Promise<ReportPresentation> {
    return mutation.mutateAsync(input);
  }
  async function loadMoreHistory(): Promise<void> {
    const cursor = historyCursor.value;
    if (!cursor || historyLoadingMore.value) return;
    const generation = historyGeneration.value;
    historyError.value = "";
    historyPageCursor.value = cursor;
    historyLoadingMore.value = true;
    await nextTick();
    try {
      const response = await historyPageQuery.refetch(true);
      if (generation !== historyGeneration.value || response.status !== "success") return;
      if (response.data.outcome !== "report_presentation_history") {
        historyError.value = t("presentation.historyChanged");
        return;
      }
      historyExtra.value = [...historyExtra.value, ...response.data.items];
      historyCursor.value = nextCursorOf(response.data.completeness);
    } catch (caught) {
      if (generation === historyGeneration.value && !useApi().isAbortError(caught)) {
        historyError.value = errorMessage(caught, t("presentation.failed"));
      }
    } finally {
      if (generation === historyGeneration.value) historyLoadingMore.value = false;
    }
  }
  function exportMarkdown(id: string, revision: number, locale: "zh-TW" | "en-US", signal?: AbortSignal) {
    return useApi().client.exportReportPresentation({ summaryId: id, revision, locale }, signal);
  }
  return {
    exportMarkdown,
    data,
    state,
    history,
    historyTotal,
    historyHasMore,
    historyLoadingMore,
    historyError,
    loading,
    saving,
    error,
    setSummary,
    reload,
    read,
    save,
    loadMoreHistory,
  };
});
