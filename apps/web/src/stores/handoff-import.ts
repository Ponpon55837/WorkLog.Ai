import { useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, nextTick, ref } from "vue";
import type {
  HandoffImportApplyInput,
  HandoffImportPreview,
  HandoffImportPreviewItem,
  HandoffImportPreviewResult,
  HandoffImportReason,
  ProjectRecord,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useToast } from "../composables/useToast";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { useWrite } from "./api-write";
import { queryKeys } from "./query-keys";
import { t, type MessageKey } from "../i18n";

/** The reasons a preview gives. Its `detail` is written in one language, so the page says each in its own. */
const reasonKeys: Partial<Record<HandoffImportReason, MessageKey>> = {
  excluded_by_user: "handoffReasons.excludedByUser",
  blocked: "handoffReasons.blocked",
  pending: "handoffReasons.pending",
  planning_only: "handoffReasons.planningOnly",
  no_explicit_completion: "handoffReasons.noExplicitCompletion",
  invalid_date: "handoffReasons.invalidDate",
  already_imported: "handoffReasons.alreadyImported",
  changed_since_import: "handoffReasons.changedSinceImport",
  record_deleted: "handoffReasons.recordDeleted",
  unreadable: "handoffReasons.unreadable",
  not_regular_file: "handoffReasons.notRegularFile",
  invalid_path: "handoffReasons.invalidPath",
};

function previewKey(project: ProjectRecord): readonly string[] {
  return [...queryKeys.projects.handoffImportPreview, project.id, project.rootPath];
}

export const useHandoffImportStore = defineStore("handoff-import", () => {
  const queryCache = useQueryCache();
  const previewProject = ref<ProjectRecord | null>(null);
  const previewVisible = ref(false);
  const previewRequestId = ref(0);
  const handoffImportProjectId = ref("");
  const handoffImportSelection = ref<string[]>([]);
  const handoffImportLoading = ref(false);
  const handoffImportApplying = ref(false);
  const handoffImportError = ref("");

  const previewQuery = useQuery({
    key: () =>
      previewProject.value ? previewKey(previewProject.value) : [...queryKeys.projects.handoffImportPreview, ""],
    enabled: false,
    query: ({ signal }): Promise<HandoffImportPreviewResult> => {
      const project = previewProject.value;
      if (!project) throw new Error(t("projects.chooseAProjectToPreview"));
      return useApi().client.previewHandoffs(project.rootPath, undefined, signal);
    },
  });

  const handoffImportPreview = computed<HandoffImportPreview | null>(() => {
    const data = previewQuery.data.value;
    return previewVisible.value && data?.outcome === "preview" ? data : null;
  });
  const importableHandoffs = computed(
    () => handoffImportPreview.value?.items.filter((item) => item.decision === "eligible") ?? [],
  );
  const selectedHandoffCount = computed(() => handoffImportSelection.value.length);

  const applyHandoffImportMutation = useWrite("importHandoffs", {
    send: (write, input: HandoffImportApplyInput) => write(input),
    background: true,
  });

  function isHandoffSelected(sourcePath: string): boolean {
    return handoffImportSelection.value.includes(sourcePath);
  }

  function toggleHandoffSelection(item: HandoffImportPreviewItem): void {
    if (item.decision !== "eligible") return;
    handoffImportSelection.value = isHandoffSelected(item.sourcePath)
      ? handoffImportSelection.value.filter((path) => path !== item.sourcePath)
      : [...handoffImportSelection.value, item.sourcePath];
  }

  function selectAllHandoffs(): void {
    handoffImportSelection.value = importableHandoffs.value.map((item) => item.sourcePath);
  }

  function clearHandoffSelection(): void {
    handoffImportSelection.value = [];
  }

  function handoffDecisionLabel(item: HandoffImportPreviewItem): string {
    if (item.decision === "eligible") return t("projects.importable");
    if (item.decision === "already_imported") return t("projects.imported");
    if (item.reason === "excluded_by_user") return t("projects.excludedByYou");
    if (item.reason === "record_deleted") return t("projects.recordDeletedSkipped");
    if (item.reason === "blocked") return t("projects.blockedSkipped");
    if (item.reason === "pending") return t("projects.pendingSkipped");
    if (item.reason === "planning_only") return t("projects.planningOnlySkipped");
    if (item.reason === "not_regular_file") return t("projects.notRegularFileSkipped");
    if (item.reason === "invalid_date") return t("projects.invalidDateSkipped");
    // Excluded, not an error: the file was read, and masking left nothing of it.
    if (item.reason === "unreadable" && item.decision === "excluded") return t("projects.maskedWholeSkipped");
    if (item.decision === "error") return t("projects.readFailed");
    return t("projects.completionStatusMissing");
  }

  function handoffReasonText(item: HandoffImportPreviewItem): string {
    const key = item.reason && reasonKeys[item.reason];
    return key ? t(key) : "";
  }

  async function previewHandoffs(project: ProjectRecord): Promise<void> {
    const requestId = ++previewRequestId.value;
    handoffImportLoading.value = true;
    handoffImportError.value = "";
    handoffImportProjectId.value = project.id;
    handoffImportSelection.value = [];
    previewVisible.value = false;
    await queryCache.cancelQueries({ key: queryKeys.projects.handoffImportPreview });
    previewProject.value = project;

    try {
      await nextTick();
      const result = await previewQuery.refetch(true);
      if (requestId !== previewRequestId.value) return;
      if (result.status !== "success") {
        const error = result.error;
        handoffImportError.value = errorMessage(error, t("projects.couldNotBuildTheHandoff"));
        useToast().showToast(handoffImportError.value);
        return;
      }
      if (result.data.outcome !== "preview") {
        useToast().showToast(result.data.reason);
        return;
      }
      previewVisible.value = true;
    } catch (error) {
      if (requestId !== previewRequestId.value || useApi().isAbortError(error)) return;
      handoffImportError.value = errorMessage(error, t("projects.couldNotBuildTheHandoff"));
      useToast().showToast(handoffImportError.value);
    } finally {
      if (requestId === previewRequestId.value) handoffImportLoading.value = false;
    }
  }

  function closeHandoffImport(): void {
    previewRequestId.value += 1;
    void queryCache.cancelQueries({ key: queryKeys.projects.handoffImportPreview });
    previewVisible.value = false;
    previewProject.value = null;
    handoffImportProjectId.value = "";
    handoffImportSelection.value = [];
    handoffImportLoading.value = false;
    handoffImportError.value = "";
  }

  async function applyHandoffImport(): Promise<void> {
    const preview = handoffImportPreview.value;
    const sourcePaths = [...handoffImportSelection.value];
    if (!preview || sourcePaths.length === 0) return;

    handoffImportApplying.value = true;
    handoffImportError.value = "";
    try {
      const result = await applyHandoffImportMutation.mutateAsync({
        projectRoot: preview.project.rootPath,
        handoffDirectory: preview.handoffDirectory,
        sourcePaths,
      });
      if (result.outcome !== "imported") {
        handoffImportError.value = result.reason;
        return;
      }

      useToast().showToast(
        t("projects.importedHandoffsSkippedFailed", {
          length: result.imported.length,
          length2: result.skipped.length,
          length3: result.failures.length,
        }),
      );
      closeHandoffImport();
    } catch (error) {
      handoffImportError.value = errorMessage(error, t("projects.couldNotApplyTheHandoff"));
    } finally {
      handoffImportApplying.value = false;
    }
  }

  return {
    handoffImportPreview,
    handoffImportProjectId,
    handoffImportLoading,
    handoffImportApplying,
    handoffImportError,
    importableHandoffs,
    selectedHandoffCount,
    isHandoffSelected,
    toggleHandoffSelection,
    selectAllHandoffs,
    clearHandoffSelection,
    handoffDecisionLabel,
    handoffReasonText,
    previewHandoffs,
    closeHandoffImport,
    applyHandoffImport,
  };
});
