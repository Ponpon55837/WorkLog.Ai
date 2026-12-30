import { defineStore } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import type {
  ImportChoices,
  ImportDifferenceRecord,
  ImportDifferenceRow,
  ImportDifferences,
  ImportDifferencesPage,
  ImportSide,
  ImportTake,
  ProjectDataStagedImportOptions,
} from "@work-intelligence/core";
import { ApiError } from "../api/client";
import { useApi } from "../composables/useApi";
import { useCursorPages } from "../composables/useCursorPages";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import {
  NO_DIFFERENCE_CHOICES,
  countDifferences,
  pickedIn,
  sentChoices,
  sharedRule,
  takenCounts,
  withPick,
  withRule,
  waitingRows,
  withoutPicks,
  type DifferenceChoices,
  type DifferenceScope,
} from "../utils/import-differences";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

/** The preview whose differences are shown. */
interface DifferencesSource {
  stagingId: string;
  /** The choices of that preview with its `expectedPlanDigest`. */
  options: ProjectDataStagedImportOptions;
  differences: ImportDifferences;
}

const EVERYTHING: DifferenceScope = { projectId: "", table: "" };

export const useImportDifferencesStore = defineStore("import-differences", () => {
  const source = shallowRef<DifferencesSource | null>(null);
  const choices = shallowRef<DifferenceChoices>(NO_DIFFERENCE_CHOICES);
  /** The digest `choices` were made on. */
  const chosenOn = ref("");
  /** The rows changed under the user's choices, which were dropped. */
  const choicesDropped = ref(false);
  const scope = ref<DifferenceScope>(EVERYTHING);
  /** The source whose rows were on the page at least once, under any filter. */
  const listedSource = shallowRef<DifferencesSource | null>(null);

  const rowsKey = () => [
    ...queryKeys.projects.importDifferences,
    { stagingId: source.value?.stagingId, plan: source.value?.options.expectedPlanDigest, ...scope.value },
  ];

  function readRows(signal: AbortSignal, cursor?: string): Promise<ImportDifferencesPage> {
    const { stagingId, options } = source.value!;
    const { projectId, table } = scope.value;
    return useApi().client.listImportDifferences(
      stagingId,
      { options, ...(projectId ? { projectId } : {}), ...(table ? { table } : {}), ...(cursor ? { cursor } : {}) },
      signal,
    );
  }

  const firstRows = useQuery<ImportDifferencesPage>({
    key: rowsKey,
    enabled: () => source.value !== null,
    query: ({ signal }) => readRows(signal),
  });

  const pages = useCursorPages<ImportDifferenceRow>({
    key: rowsKey,
    firstPage: () => (source.value ? firstRows.data.value : undefined),
    loadPage: (cursor, signal) => readRows(signal, cursor),
    failureMessage: () => t("importDifferences.moreFailed"),
  });

  const differences = computed(() => source.value?.differences ?? null);
  const total = computed(() => (differences.value ? countDifferences(differences.value) : 0));
  const inScope = computed(() => (differences.value ? countDifferences(differences.value, scope.value) : 0));
  const taken = computed(() => (differences.value ? takenCounts(differences.value, choices.value) : null));
  const waits = computed(() => (differences.value ? waitingRows(differences.value, choices.value) : null));
  const rule = computed(() => (differences.value ? sharedRule(differences.value, choices.value, scope.value) : null));
  const picked = computed(() => pickedIn(choices.value, scope.value));
  const rowsRead = computed(() => pages.first.value !== undefined);
  const listed = computed(() => source.value !== null && listedSource.value === source.value);
  /** The data moved on after the preview these rows belong to. */
  const outdated = computed(() => {
    const error = firstRows.error.value;
    return error instanceof ApiError && error.code === "import_plan_changed";
  });
  const rowsError = computed(() =>
    firstRows.error.value ? errorMessage(firstRows.error.value, t("importDifferences.rowsFailed")) : "",
  );

  /** Choices hold exactly as long as the digest does: another preview of the same rows keeps them, anything else starts over. */
  function show(next: DifferencesSource | null): void {
    source.value = next;
    if (!next || next.differences.digest === chosenOn.value) return;
    if (choices.value !== NO_DIFFERENCE_CHOICES) choicesDropped.value = true;
    choices.value = NO_DIFFERENCE_CHOICES;
    scope.value = EVERYTHING;
    chosenOn.value = next.differences.digest;
  }

  function forget(): void {
    source.value = null;
    listedSource.value = null;
    choices.value = NO_DIFFERENCE_CHOICES;
    chosenOn.value = "";
    choicesDropped.value = false;
    scope.value = EVERYTHING;
  }

  function change(next: DifferenceChoices): void {
    choices.value = next;
    choicesDropped.value = false;
  }

  function chooseScope(next: Partial<DifferenceScope>): void {
    scope.value = { ...scope.value, ...next };
  }

  function chooseAll(take: ImportTake): void {
    if (differences.value) change(withRule(differences.value, choices.value, scope.value, take));
  }

  function chooseOne(record: ImportDifferenceRecord, side: ImportSide): void {
    change(withPick(choices.value, record, side));
  }

  function dropPicks(): void {
    change(withoutPicks(choices.value, scope.value));
  }

  function choicesToSend(): ImportChoices | undefined {
    return differences.value ? sentChoices(differences.value, choices.value) : undefined;
  }

  function reloadRows(): void {
    void firstRows.refetch();
  }

  watch(pages.first, (rows) => {
    if (rows) listedSource.value = source.value;
  });

  return {
    differences,
    choices,
    choicesDropped,
    scope,
    total,
    inScope,
    taken,
    waits,
    rule,
    picked,
    rows: pages.items,
    rowsRead,
    listed,
    rowsError,
    outdated,
    hasMore: pages.hasMore,
    loadingMore: pages.loading,
    moreError: pages.error,
    show,
    forget,
    chooseScope,
    chooseAll,
    chooseOne,
    dropPicks,
    choicesToSend,
    reloadRows,
    loadMore: pages.loadMore,
  };
});
