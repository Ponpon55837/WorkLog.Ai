import { computed, ref, type Ref } from "vue";
import { storeToRefs } from "pinia";
import { KNOWLEDGE_PAGE_DEFAULTS, type KnowledgePageRecord, type ProjectRecord } from "@work-intelligence/core";
import { useKnowledgePagesStore } from "../stores/knowledge-pages";
import { knowledgePageQuestion, knowledgePageTitle } from "../utils/knowledge-page-words";
import { inAddedOrder } from "../utils/project-order";
import { t } from "../i18n";

export interface PageRow {
  key: string;
  projectId: string;
  projectName: string;
  slug: string;
  title: string;
  question: string;
  page?: KnowledgePageRecord;
}

/** A default page a project does not have yet is listed under this prefix; it has no id the address could name. */
export const MISSING_PAGE = "missing-";

/** The knowledge page list's rows: the saved pages, a filtered project's missing defaults, project by project. */
export function useKnowledgePageRows(options: {
  pages: Ref<readonly KnowledgePageRecord[]>;
  projects: () => readonly ProjectRecord[];
  projectId: Ref<string>;
}) {
  const statusFilter = ref("all");
  const statusItems = [
    { value: "all", label: t("knowledge.allStatuses") },
    { value: "has_new_data", label: t("common.newDataAvailable") },
    { value: "needs_review", label: t("knowledge.sourcesNeedChecking") },
    { value: "fresh", label: t("common.upToDate") },
    { value: "empty", label: t("common.waitingForTheAgentTo") },
    { value: "missing", label: t("common.notCreatedYet") },
    { value: "update_requested", label: t("knowledge.updateRequested") },
  ];
  const projectOrder = computed(() => inAddedOrder(options.projects()).map((project) => project.id));
  const projectsById = computed(() => new Map(options.projects().map((project) => [project.id, project])));
  const rows = computed<PageRow[]>(() => {
    const saved: PageRow[] = options.pages.value.map((page) => ({
      key: page.id,
      projectId: page.projectId,
      projectName: projectName(page.projectId),
      slug: page.slug,
      title: knowledgePageTitle(page.title, page.slug),
      question: knowledgePageQuestion(page.question, page.slug),
      page,
    }));
    const project = projectsById.value.get(options.projectId.value);
    if (!project) return saved;
    const existing = new Set(saved.map((row) => row.slug));
    const missing = KNOWLEDGE_PAGE_DEFAULTS.filter((item) => !existing.has(item.slug)).map((item) => ({
      key: `${MISSING_PAGE}${item.slug}`,
      projectId: project.id,
      projectName: project.name,
      slug: item.slug,
      title: knowledgePageTitle(item.title, item.slug),
      question: knowledgePageQuestion(item.question, item.slug),
    }));
    return [...missing, ...saved];
  });
  const filteredRows = computed(() =>
    rows.value.filter((row) => {
      const status = statusFilter.value;
      if (status === "all") return true;
      if (status === "needs_review") return Boolean(row.page?.needsReview);
      if (status === "update_requested") return Boolean(row.page?.updateRequestedAt);
      return (row.page?.status ?? "missing") === status;
    }),
  );
  /** Two projects of the same name are told apart by the end of their folder. */
  const labelledRows = computed(() => {
    const names = new Map(filteredRows.value.map((row) => [row.projectId, row.projectName]));
    const counts = new Map<string, number>();
    for (const name of names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
    return filteredRows.value
      .map((row) =>
        (counts.get(row.projectName) ?? 0) > 1
          ? { ...row, projectName: `${row.projectName} · ${projectHint(row.projectId)}` }
          : row,
      )
      .sort((a, b) => projectOrder.value.indexOf(a.projectId) - projectOrder.value.indexOf(b.projectId));
  });

  function projectName(id: string): string {
    return projectsById.value.get(id)?.name ?? t("knowledge.unknownProject");
  }

  function projectHint(id: string): string {
    const root = projectsById.value.get(id)?.rootPath;
    return root ? root.split(/[\\/]/).filter(Boolean).slice(-2).join("/") : id.slice(0, 8);
  }

  return { statusFilter, statusItems, rows, filteredRows, labelledRows, projectsById, projectName };
}

/** The row on show: the page the address names, or a not-yet-created one that only this screen remembers. */
export function useChosenPageRow() {
  const pagesStore = useKnowledgePagesStore();
  const { openPageId } = storeToRefs(pagesStore);
  const missingKey = ref("");

  return computed({
    get: () => openPageId.value ?? missingKey.value,
    set: (id: string) => {
      missingKey.value = id.startsWith(MISSING_PAGE) ? id : "";
      if (id && !id.startsWith(MISSING_PAGE)) pagesStore.showPage(id);
      else pagesStore.closePage();
    },
  });
}
