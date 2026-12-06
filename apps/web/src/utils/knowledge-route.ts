import type { RouteLocationRaw } from "vue-router";

/** The address of one Knowledge record: its own id and project, never its title, so same-named records stay apart. */
export function knowledgeRoute(projectId: string | undefined, knowledgeId: string): RouteLocationRaw {
  return {
    name: "knowledge",
    params: { tab: "list" },
    query: projectId ? { project: projectId, knowledge: knowledgeId } : { knowledge: knowledgeId },
  };
}
