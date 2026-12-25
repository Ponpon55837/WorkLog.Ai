<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import type { KnowledgeKind, KnowledgeStatus } from "@work-intelligence/core";
import KnowledgeCandidateEditorDialog from "../components/domain/KnowledgeCandidateEditorDialog.vue";
import KnowledgeEntries from "../components/domain/KnowledgeEntries.vue";
import KnowledgeHead from "../components/domain/KnowledgeHead.vue";
import KnowledgePending from "../components/domain/KnowledgePending.vue";
import KnowledgePages from "../components/domain/KnowledgePages.vue";
import UiSkeleton from "../components/ui/UiSkeleton.vue";
import Workbench from "../components/layout/Workbench.vue";
import { enumQuery, pageQuery, stringQuery, useRouteQuery } from "../composables/useRouteQuery";
import { router } from "../router";
import { useAgentReviewStore } from "../stores/agent-review";
import { useProjectsStore } from "../stores/projects";
import { useKnowledgeStore } from "../stores/knowledge";
import { useKnowledgeKindCountsStore } from "../stores/knowledge-kind-counts";
import { useKnowledgePagesStore } from "../stores/knowledge-pages";
import { useSessionDecisionsStore } from "../stores/session-decisions";
import { knowledgeKindLabels, listPageSizeOptions } from "../utils/labels";
import { t } from "../i18n";

type KnowledgeTab = "list" | "pages" | "candidates" | "decisions";
const knowledgeTabs: readonly KnowledgeTab[] = ["decisions", "candidates", "list", "pages"];
const LIST_ONLY_QUERY_KEYS = [
  "q",
  "kind",
  "status",
  "convention",
  "possiblyStale",
  "unreported",
  "page",
  "size",
  "knowledge",
] as const;

const knowledgeStore = useKnowledgeStore();
const {
  knowledgePage,
  knowledgePageSize,
  knowledgePageInfo,
  knowledgeQuery,
  knowledgeKind,
  knowledgeProjectId,
  knowledgeStatus,
  knowledgeConvention,
  knowledgePossiblyStale,
  knowledgeUnreported,
  knowledgeBaselineTotal,
} = storeToRefs(knowledgeStore);
const kindCountsStore = useKnowledgeKindCountsStore();

const kinds = Object.keys(knowledgeKindLabels) as KnowledgeKind[];
useRouteQuery("q", knowledgeQuery, stringQuery());
useRouteQuery("kind", knowledgeKind, enumQuery<KnowledgeKind | "">(["", ...kinds], ""));
useRouteQuery("project", knowledgeProjectId, stringQuery());
useRouteQuery("status", knowledgeStatus, enumQuery<KnowledgeStatus>(["active", "archived"], "active"));
useRouteQuery("convention", knowledgeConvention, enumQuery<"" | "only">(["", "only"], ""));
useRouteQuery("possiblyStale", knowledgePossiblyStale, enumQuery<"" | "only">(["", "only"], ""));
useRouteQuery("unreported", knowledgeUnreported, enumQuery<"" | "only">(["", "only"], ""));
useRouteQuery("page", knowledgePage, pageQuery());
useRouteQuery(
  "size",
  knowledgePageSize,
  enumQuery(
    listPageSizeOptions.map((option) => option.value),
    10,
  ),
);
const route = useRoute();

// The page owns the candidate and decision queries so every tab can show its count, not only the open one.
const agentReviewStore = useAgentReviewStore();
const { filter: reviewFilter } = storeToRefs(agentReviewStore);
useRouteQuery("review", reviewFilter, enumQuery(["pending", "agent"] as const, "pending"));
const decisionStore = useSessionDecisionsStore();
const { pendingCount, decisionsLoaded, decisionsError } = storeToRefs(decisionStore);
const { candidateTotal, candidatesLoaded, knowledgeLoaded, staleKnowledgeTotal, staleKnowledgeSettled } =
  storeToRefs(knowledgeStore);
const projectsStore = useProjectsStore();
const { trackedProjects, projectsLoaded } = storeToRefs(projectsStore);
const pagesStore = useKnowledgePagesStore();
const { pages, pagesLoaded, openPageId } = storeToRefs(pagesStore);
useRouteQuery("knowledgePage", openPageId, {
  defaultValue: null,
  parse: (raw) => raw || null,
  serialize: (value) => value ?? "",
});

const entryTab = ref<KnowledgeTab | null>(null);
const selectedKnowledgeId = ref("");
const targetedDecisionId = ref("");
useRouteQuery("knowledge", selectedKnowledgeId, stringQuery());
useRouteQuery("decision", targetedDecisionId, stringQuery());

const isAgentView = computed(() => reviewFilter.value === "agent");
const selectedProjectRoot = computed(
  () => trackedProjects.value.find((project) => project.id === knowledgeProjectId.value)?.rootPath,
);
const routeTab = computed(() => {
  const value = String(route.params.tab ?? "");
  return (knowledgeTabs as readonly string[]).includes(value) ? (value as KnowledgeTab) : null;
});
const tab = computed<KnowledgeTab>({
  get: () => routeTab.value ?? entryTab.value ?? "decisions",
  set: (value) => void router.replace({ name: "knowledge", params: { tab: value }, query: route.query }),
});

/** Candidates and decisions wait in the same list; the older candidates address stays and lists them first. */
const headTab = computed<KnowledgeTab>({
  get: () => (tab.value === "candidates" ? "decisions" : tab.value),
  set: (value) => (tab.value = value),
});
const tabPending = computed(() => routeTab.value === null && entryTab.value === null);

const knowledgeTabCount = computed(() =>
  knowledgeBaselineTotal.value === undefined || knowledgeBaselineTotal.value === knowledgePageInfo.value.total
    ? knowledgePageInfo.value.total
    : t("common.filteredCount", { shown: knowledgePageInfo.value.total, total: knowledgeBaselineTotal.value }),
);

/** Decisions, Knowledge that may be out of date and candidates: the number the tab and the reader both show. */
const waitingTotal = computed(() => pendingCount.value + staleKnowledgeTotal.value + candidateTotal.value);
const waitingCounted = computed(() => decisionsLoaded.value && candidatesLoaded.value && staleKnowledgeSettled.value);

// A tab shows its count only once that count has loaded; "0" before then would read as "nothing here".
const tabs = computed(() => [
  {
    value: "list" as const,
    label: t("knowledge.entries"),
    count: knowledgeLoaded.value ? knowledgeTabCount.value : undefined,
  },
  {
    value: "pages" as const,
    label: t("common.knowledgePages"),
    count: pagesLoaded.value ? pages.value.length : undefined,
  },
  {
    value: "decisions" as const,
    label: t("knowledge.pendingTab"),
    count: waitingCounted.value ? waitingTotal.value : undefined,
  },
]);
// A bare /knowledge opens the decisions tab while something waits for review, once the counts are known; a failed
// count falls back to Knowledge. Links from before the tabs became a route parameter carried list filters on /knowledge.
watch(
  [routeTab, decisionsLoaded, decisionsError],
  ([chosen, loaded, failed]) => {
    if (chosen) {
      entryTab.value = null;
    } else if (LIST_ONLY_QUERY_KEYS.some((key) => key in route.query)) {
      entryTab.value = "list";
      void router.replace({ name: "knowledge", params: { tab: "list" }, query: route.query });
    } else if ((loaded || failed) && entryTab.value === null) {
      entryTab.value = pendingCount.value > 0 ? "decisions" : "list";
    }
  },
  { immediate: true },
);
watch(
  [tab, knowledgeProjectId, knowledgeStatus],
  () => {
    kindCountsStore.scope =
      tab.value === "list" ? { projectId: knowledgeProjectId.value, status: knowledgeStatus.value } : null;
  },
  { immediate: true },
);
// What the Agent processed is listed with what waits, including the Knowledge the entries tab used to list.
watch(
  [routeTab, isAgentView],
  ([chosen, agentView]) => {
    if (chosen === "list" && agentView) {
      void router.replace({ name: "knowledge", params: { tab: "decisions" }, query: route.query });
    }
  },
  { immediate: true },
);
watch(
  [tab, isAgentView],
  ([value, agentView]) =>
    agentReviewStore.setKnowledgeActive((value === "decisions" || value === "candidates") && agentView),
  { immediate: true },
);

watch(knowledgeProjectId, (projectId) => knowledgeStore.setStaleKnowledgeActive(true, projectId), { immediate: true });

// The entries tab reads its own list; the other tabs read it for the count alone. After the flush, so that leaving
// the entries tab cannot switch the read off again.
watch(
  tab,
  (value) => {
    if (value !== "list") knowledgeStore.setKnowledgeListActive(true);
  },
  { immediate: true, flush: "post" },
);
watch(
  () => !knowledgeProjectId.value || projectsLoaded.value,
  (ready) => pagesStore.setScopeReady(ready),
  { immediate: true },
);

watch(
  () => selectedProjectRoot.value,
  (root) => {
    decisionStore.setListActive(true, root);
    agentReviewStore.setScope(root ? knowledgeProjectId.value : "", root);
    agentReviewStore.setActive(true);
    pagesStore.setListActive(true, root);
    void knowledgeStore.loadCandidates(root);
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  kindCountsStore.scope = null;
  knowledgeStore.setCandidatesActive(false);
  knowledgeStore.setStaleKnowledgeActive(false);
  knowledgeStore.setKnowledgeListActive(false);
});
onBeforeUnmount(() => {
  decisionStore.setListActive(false);
  agentReviewStore.setActive(false);
  agentReviewStore.setKnowledgeActive(false);
});
onBeforeUnmount(() => {
  pagesStore.setListActive(false);
  pagesStore.closePage();
});
</script>

<template>
  <KnowledgeCandidateEditorDialog :project-root="selectedProjectRoot" />

  <Workbench v-if="tabPending">
    <UiSkeleton :count="3" :label="t('knowledge.loadingWorkKnowledge')" />
  </Workbench>

  <KnowledgeEntries v-else-if="tab === 'list'" v-model:chosen="selectedKnowledgeId">
    <template #head>
      <KnowledgeHead v-model:tab="headTab" v-model:project-id="knowledgeProjectId" :tabs="tabs" />
    </template>
  </KnowledgeEntries>

  <KnowledgePages v-else-if="tab === 'pages'" v-model:project-id="knowledgeProjectId" :projects="trackedProjects">
    <template #head>
      <KnowledgeHead v-model:tab="headTab" v-model:project-id="knowledgeProjectId" :tabs="tabs" />
    </template>
  </KnowledgePages>

  <KnowledgePending
    v-else
    v-model:project-id="knowledgeProjectId"
    :projects="trackedProjects"
    :project-root="selectedProjectRoot"
    :highlight-id="targetedDecisionId"
    :candidates-first="tab === 'candidates'"
    :total="waitingTotal"
  >
    <template #head>
      <KnowledgeHead v-model:tab="headTab" v-model:project-id="knowledgeProjectId" :tabs="tabs" />
    </template>
  </KnowledgePending>
</template>
