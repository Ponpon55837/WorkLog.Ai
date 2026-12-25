<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import { PhArticle, PhBookOpen, PhSealQuestion, PhLightbulb } from "@phosphor-icons/vue";
import type { KnowledgeKind, KnowledgeStatus } from "@work-intelligence/core";
import PageHeader from "../components/layout/PageHeader.vue";
import PageToolbar from "../components/layout/PageToolbar.vue";
import AgentKnowledgeReviewBox from "../components/domain/AgentKnowledgeReviewBox.vue";
import AgentReviewRequestBox from "../components/domain/AgentReviewRequestBox.vue";
import KnowledgeCandidateEditorDialog from "../components/domain/KnowledgeCandidateEditorDialog.vue";
import KnowledgeCandidatesBox from "../components/domain/KnowledgeCandidatesBox.vue";
import KnowledgeEntries from "../components/domain/KnowledgeEntries.vue";
import AgentDecisionReviewBox from "../components/domain/AgentDecisionReviewBox.vue";
import ProjectFilterSelect from "../components/domain/ProjectFilterSelect.vue";
import KnowledgePagePanel from "../components/domain/KnowledgePagePanel.vue";
import KnowledgePagesBox from "../components/domain/KnowledgePagesBox.vue";
import UiSkeleton from "../components/ui/UiSkeleton.vue";
import UiSplitLayout from "../components/ui/UiSplitLayout.vue";
import UiUnderlineNav from "../components/ui/UiUnderlineNav.vue";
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
const { candidates, candidatesLoaded, knowledgeLoaded } = storeToRefs(knowledgeStore);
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

const tabPending = computed(() => routeTab.value === null && entryTab.value === null);

const knowledgeTabCount = computed(() =>
  knowledgeBaselineTotal.value === undefined || knowledgeBaselineTotal.value === knowledgePageInfo.value.total
    ? knowledgePageInfo.value.total
    : t("common.filteredCount", { shown: knowledgePageInfo.value.total, total: knowledgeBaselineTotal.value }),
);

// A tab shows its count only once that count has loaded; "0" before then would read as "nothing here".
const tabs = computed(() => [
  {
    value: "list" as const,
    label: t("knowledge.entries"),
    icon: PhBookOpen,
    count: knowledgeLoaded.value ? knowledgeTabCount.value : undefined,
  },
  {
    value: "pages" as const,
    label: t("common.knowledgePages"),
    icon: PhArticle,
    count: pagesLoaded.value ? pages.value.length : undefined,
  },
  {
    value: "decisions" as const,
    label: t("knowledge.decisionsToConfirm"),
    icon: PhSealQuestion,
    count: decisionsLoaded.value ? pendingCount.value : undefined,
  },
  {
    value: "candidates" as const,
    label: t("knowledge.candidates"),
    icon: PhLightbulb,
    count: candidatesLoaded.value ? candidates.value.length : undefined,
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
watch([tab, isAgentView], ([value, agentView]) => agentReviewStore.setKnowledgeActive(value === "list" && agentView), {
  immediate: true,
});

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
  <KnowledgePagePanel :projects="trackedProjects" />

  <KnowledgeEntries v-if="tab === 'list' && !tabPending && !isAgentView" v-model:chosen="selectedKnowledgeId">
    <template #head>
      <PageHeader class="knowledge-head">
        <template #actions><ProjectFilterSelect v-model="knowledgeProjectId" /></template>
      </PageHeader>
      <UiUnderlineNav v-model="tab" :items="tabs" :label="t('knowledge.workKnowledgeTabs')" id-prefix="knowledge" />
    </template>
  </KnowledgeEntries>

  <template v-else>
    <PageHeader />

    <PageToolbar>
      <UiUnderlineNav
        v-if="!tabPending"
        v-model="tab"
        :items="tabs"
        :label="t('knowledge.workKnowledgeTabs')"
        id-prefix="knowledge"
      />
    </PageToolbar>

    <UiSkeleton v-if="tabPending" :count="3" :label="t('knowledge.loadingWorkKnowledge')" />
    <UiSplitLayout
      v-else-if="tab === 'decisions'"
      id="knowledge-panel-decisions"
      role="tabpanel"
      aria-labelledby="knowledge-tab-decisions"
    >
      <template #main
        ><AgentDecisionReviewBox :project-root="selectedProjectRoot" :highlight-id="targetedDecisionId"
      /></template>
      <template #aside>
        <AgentReviewRequestBox v-model:project-id="knowledgeProjectId" :projects="trackedProjects" />
      </template>
    </UiSplitLayout>
    <section
      v-else-if="tab === 'pages'"
      id="knowledge-panel-pages"
      role="tabpanel"
      aria-labelledby="knowledge-tab-pages"
    >
      <KnowledgePagesBox v-model:project-id="knowledgeProjectId" :projects="trackedProjects" />
    </section>
    <UiSplitLayout
      v-else-if="tab === 'candidates'"
      id="knowledge-panel-candidates"
      role="tabpanel"
      aria-labelledby="knowledge-tab-candidates"
    >
      <template #main>
        <KnowledgeCandidatesBox :projects="trackedProjects" :project-root="selectedProjectRoot" />
      </template>
      <template #aside>
        <AgentReviewRequestBox v-model:project-id="knowledgeProjectId" :projects="trackedProjects" />
      </template>
    </UiSplitLayout>
    <UiSplitLayout v-else>
      <template #main>
        <AgentKnowledgeReviewBox
          id="knowledge-panel-list"
          role="tabpanel"
          aria-labelledby="knowledge-tab-list"
          :projects="trackedProjects"
          :project-root="selectedProjectRoot"
        />
      </template>
      <template #aside>
        <AgentReviewRequestBox v-model:project-id="knowledgeProjectId" :projects="trackedProjects" />
      </template>
    </UiSplitLayout>
  </template>
</template>

<style scoped>
/* The head sits in a narrow column: the project choice stays beside the title. */
.knowledge-head :deep(.page-header__copy) {
  flex-basis: 0;
}

.knowledge-head :deep(.page-header__actions) {
  flex: 0 1 auto;
}
</style>
