import { computed } from "vue";
import { useProjectsStore } from "../stores/projects";

/** Groups a list by project, keeping the order in which the list first names each one. */
export function useProjectGroups<T extends { projectId: string; projectName?: string }>(items: () => readonly T[]) {
  const projectsStore = useProjectsStore();
  const groups = computed(() => {
    const byProject = new Map<string, T[]>();
    for (const item of items()) {
      const group = byProject.get(item.projectId);
      if (group) group.push(item);
      else byProject.set(item.projectId, [item]);
    }
    return [...byProject].map(([projectId, members]) => ({
      projectId,
      name: projectsStore.displayName(projectId, members[0]?.projectName ?? projectId),
      items: members,
    }));
  });
  /** The items in the order the groups show them. */
  const ordered = computed(() => groups.value.flatMap((group) => group.items));

  return { groups, ordered };
}
