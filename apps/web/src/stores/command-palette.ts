import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { queryKeys } from "./query-keys";

export const useCommandPaletteStore = defineStore("command-palette", () => {
  const isOpen = ref(false);
  const searchTerm = ref("");
  const enabled = computed(() => isOpen.value && searchTerm.value.length >= 2);
  // Each source is a query of its own: what one could not search or failed to answer is never read as finding nothing.
  const sessionQuery = useQuery({
    key: () => [...queryKeys.commandPalette.search, "sessions", searchTerm.value],
    enabled,
    query: ({ signal }) => useApi().client.listSessions({ q: searchTerm.value, pageSize: 5 }, signal),
  });
  const knowledgeQuery = useQuery({
    key: () => [...queryKeys.commandPalette.search, "knowledge", searchTerm.value],
    enabled,
    query: ({ signal }) => useApi().client.searchKnowledge({ q: searchTerm.value, pageSize: 5 }, signal),
  });
  const searching = computed(
    () => enabled.value && [sessionQuery, knowledgeQuery].some(({ data, error }) => !data.value && !error.value),
  );

  // Knowledge page text has its own request, sent after the other two have ended: it reads the pages themselves, and
  // neither its time nor its failure is theirs.
  const pageQuery = useQuery({
    key: () => [...queryKeys.commandPalette.pageSearch, searchTerm.value],
    enabled: () => enabled.value && !searching.value,
    query: ({ signal }) => useApi().client.searchKnowledgePages(searchTerm.value, signal),
  });

  const sessionResult = computed(() =>
    enabled.value && !sessionQuery.error.value ? sessionQuery.data.value : undefined,
  );
  const knowledgeResult = computed(() => {
    const result = enabled.value && !knowledgeQuery.error.value ? knowledgeQuery.data.value : undefined;
    return result?.outcome === "knowledge" ? result : undefined;
  });
  const sessions = computed(() => sessionResult.value?.items ?? []);
  const knowledge = computed(() => knowledgeResult.value?.items ?? []);
  /** Records too large to search, so one not listed may still match. */
  const sessionsSkipped = computed(() => sessionResult.value?.searchSkippedRecords ?? 0);
  const knowledgeSkipped = computed(() => knowledgeResult.value?.searchSkippedRecords ?? 0);
  const sessionsFailed = computed(() => enabled.value && Boolean(sessionQuery.error.value));
  const knowledgeFailed = computed(() => enabled.value && Boolean(knowledgeQuery.error.value));
  /** The term `sessions` and `knowledge` answer; the input can be ahead of it. */
  const resultsTerm = computed(() => searchTerm.value);

  const pageResult = computed(() => (enabled.value && !pageQuery.error.value ? pageQuery.data.value : undefined));
  const knowledgePages = computed(() => pageResult.value?.items ?? []);
  /** Matching pages beyond those listed; 0 while the search was cut, which cannot say. */
  const moreKnowledgePages = computed(() => pageResult.value?.morePages ?? 0);
  /** The search stopped at its budget, so a page not listed may still match. */
  const knowledgePagesPartial = computed(() => pageResult.value?.completeness.state === "partial");
  const knowledgePagesFailed = computed(() => enabled.value && Boolean(pageQuery.error.value));
  const searchingKnowledgePages = computed(() => enabled.value && !pageQuery.data.value && !pageQuery.error.value);

  function setOpen(value: boolean): void {
    isOpen.value = value;
    if (!value) searchTerm.value = "";
  }

  function setSearchTerm(value: string): void {
    searchTerm.value = value.trim();
  }

  return {
    sessions,
    sessionsSkipped,
    sessionsFailed,
    knowledge,
    knowledgeSkipped,
    knowledgeFailed,
    knowledgePages,
    moreKnowledgePages,
    knowledgePagesPartial,
    knowledgePagesFailed,
    searchingKnowledgePages,
    resultsTerm,
    searching,
    setOpen,
    setSearchTerm,
  };
});
