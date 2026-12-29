import { useQuery } from "@pinia/colada";
import { computed } from "vue";
import type { KnowledgePageListResult } from "@work-intelligence/core";
import { queryKeys } from "../stores/query-keys";
import { useApi } from "./useApi";

/** The knowledge pages of a project that name one Session as a source; shares its read with the page list. */
export function useCitingPages(options: { projectRoot: () => string; sessionId: () => string }) {
  const query = useQuery<KnowledgePageListResult>({
    key: () => [...queryKeys.knowledge.pages, options.projectRoot()],
    enabled: () => Boolean(options.projectRoot()),
    query: ({ signal }) => useApi().client.listKnowledgePages(options.projectRoot(), signal),
  });

  return computed(() => {
    const result = query.data.value;
    if (result?.outcome !== "knowledge_pages") return [];
    return result.items.filter((page) =>
      page.sections.some((section) => section.sourceSessionIds.includes(options.sessionId())),
    );
  });
}
