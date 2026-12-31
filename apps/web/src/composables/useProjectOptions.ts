import { computed, type ComputedRef } from "vue";
import { storeToRefs } from "pinia";
import { useProjectsStore } from "../stores/projects";
import type { SelectOption } from "../components/ui/types";
import { t } from "../i18n";

type ProjectOptionsInput = {
  allLabel?: () => string | null;
  scope?: () => "tracked" | "all";
};

/** Project choices from the projects store, so a selected project never narrows what else can be picked. */
export function useProjectOptions(input: ProjectOptionsInput = {}): ComputedRef<SelectOption<string>[]> {
  const projectsStore = useProjectsStore();
  const { projects, trackedProjects } = storeToRefs(projectsStore);
  return computed(() => {
    const everyProject = input.scope?.() === "all";
    const allLabel = input.allLabel ? input.allLabel() : t("common.allProjects");
    const source = everyProject ? projects.value : trackedProjects.value;
    const items = source.map((project) => ({
      value: project.id,
      label: projectsStore.displayName(project.id, project.name),
    }));
    return allLabel === null ? items : [{ value: "", label: allLabel }, ...items];
  });
}
