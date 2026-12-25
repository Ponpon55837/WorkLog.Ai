<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import {
  PhArrowSquareOut,
  PhFolder,
  PhGitDiff,
  PhClockCounterClockwise,
  PhPencilSimple,
  PhSparkle,
  PhTrash,
} from "@phosphor-icons/vue";
import { isDefaultKnowledgePageSlug, KNOWLEDGE_PAGE_INSUFFICIENT, type ProjectRecord } from "@work-intelligence/core";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useToast } from "../../composables/useToast";
import { useKnowledgePagesStore } from "../../stores/knowledge-pages";
import { useSessionsStore } from "../../stores/sessions";
import { errorMessage, formatDate, formatRelative } from "../../utils/format";
import { pageTextBlocks } from "../../utils/knowledge-page-text";
import { knowledgePageReviewReasonLabels, knowledgePageStatusVisual } from "../../utils/status";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSidePanel from "../ui/UiSidePanel.vue";
import UiSidePanelHeader from "../ui/UiSidePanelHeader.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import KnowledgePageDiff from "./KnowledgePageDiff.vue";
import KnowledgePageDownloadButton from "./KnowledgePageDownloadButton.vue";
import KnowledgePageEditorDialog from "./KnowledgePageEditorDialog.vue";
import KnowledgePageLimitNotice from "./KnowledgePageLimitNotice.vue";
import KnowledgePageSources from "./KnowledgePageSources.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

const props = defineProps<{ projects: readonly ProjectRecord[] }>();

const authorLabels = { agent: "Agent", web: t("knowledge.editedByHand") } as const;

const pagesStore = useKnowledgePagesStore();
const {
  openPage,
  openPageId,
  sectionTarget,
  versions,
  versionsLoading,
  versionsError,
  sources,
  shownVersionId,
  shownVersion,
  shownVersionLoading,
  shownVersionUnavailable,
  previousVersionId,
  previousVersion,
  previousVersionLoading,
  comparing,
  hasOlderVersions,
  olderVersionsLoading,
  olderVersionsError,
} = storeToRefs(pagesStore);
const sessionsStore = useSessionsStore();
const { showToast } = useToast();
const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

const editorOpen = ref(false);
const requesting = ref(false);
const deleting = ref(false);
/** Sits above the panel's content: where "the top" is, and the way to the section headings. */
const topMark = ref<HTMLElement | null>(null);

const project = computed(() => props.projects.find((item) => item.id === openPage.value?.projectId));
const deletable = computed(() => Boolean(openPage.value && !isDefaultKnowledgePageSlug(openPage.value.slug)));
const viewingOlder = computed(() => shownVersionId.value !== null);
// The current version shows the listed page record; an older one shows its by-ID read, never the current text.
const shown = computed(() => (viewingOlder.value ? shownVersion.value : (openPage.value ?? undefined)));
const shownNumber = computed(
  () => versions.value.find((version) => version.id === shownVersionId.value)?.version ?? shownVersion.value?.version,
);
const visibleSections = computed(() =>
  comparing.value && previousVersionId.value
    ? []
    : (shown.value?.sections ?? []).map((section) => ({ section, blocks: pageTextBlocks(section.content) })),
);
const sourceTitles = computed(() => {
  const titles = new Map(sources.value.map((source) => [source.id, source.title]));
  for (const section of openPage.value?.reviewSections ?? []) {
    for (const source of section.sources) titles.set(source.sourceSessionId, source.title);
  }
  return titles;
});

function reviewSourcesForHeading(heading: string) {
  if (viewingOlder.value) return [];
  return openPage.value?.reviewSections?.find((section) => section.heading === heading)?.sources ?? [];
}

function close(): void {
  pagesStore.closePage();
}

function openSource(sessionId: string): void {
  // The Session panel is also a modal side panel; close this one so focus moves cleanly.
  close();
  void sessionsStore.openSessionDetail(sessionId, {
    failureMessage: t("knowledge.couldNotLoadTheSourceSessionOfThis"),
  });
}

async function requestUpdate(): Promise<void> {
  const page = openPage.value;
  if (!page || !project.value) return;
  requesting.value = true;
  try {
    const result = await pagesStore.requestUpdate({ projectRoot: project.value.rootPath, slug: page.slug });
    showToast(
      result.outcome === "knowledge_page_update_requested"
        ? t("knowledge.updateRequestedSayUpdateKnowledge")
        : (result.reason ?? t("knowledge.couldNotRequestAnUpdate")),
      result.outcome === "knowledge_page_update_requested" ? "success" : "danger",
    );
  } catch (error) {
    showToast(errorMessage(error, t("knowledge.couldNotRequestAnUpdate")), "danger");
  } finally {
    requesting.value = false;
  }
}

async function openAt(index: number | null): Promise<void> {
  await nextTick();
  if (index === null) {
    topMark.value?.scrollIntoView({ block: "start" });
    return;
  }
  const heading = topMark.value?.parentElement?.querySelector<HTMLElement>(`[data-section-index="${index}"]`);
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: "start", behavior: reducedMotion.value ? "auto" : "smooth" });
}

async function deletePage(): Promise<void> {
  deleting.value = true;
  try {
    await pagesStore.deleteOpenPage();
  } finally {
    deleting.value = false;
  }
}

// The editor saves to the page on show, so a draft must not stay open when another page takes its place.
watch(openPageId, () => (editorOpen.value = false));

watch(
  sectionTarget,
  (target) => {
    // Under the editor the panel must not take the focus.
    if (target && !editorOpen.value) void openAt(target.index);
  },
  { flush: "post" },
);
</script>

<template>
  <UiSidePanel
    :open="Boolean(openPage)"
    :label="t('common.knowledgePages')"
    :width="720"
    storage-key="knowledge-page"
    @close="close"
  >
    <template #header>
      <UiSidePanelHeader :title="shown?.title ?? ''" :close-label="t('knowledge.closeKnowledgePage')" @close="close">
        <p class="page-panel__question">{{ shown?.question }}</p>
        <div v-if="openPage" class="page-panel__meta">
          <UiLabel v-if="project" :icon="PhFolder">{{ project.name }}</UiLabel>
          <StatusLabel :status="knowledgePageStatusVisual[openPage.status]" />
          <UiLabel v-if="openPage.needsReview" tone="danger">{{ t("knowledge.citedSourcesNeedChecking") }}</UiLabel>
          <UiLabel v-if="openPage.newSessionCount > 0" tone="accent">{{
            t("knowledge.newSessionsToAssessCount", { newSessionCount: openPage.newSessionCount })
          }}</UiLabel>
          <UiLabel v-if="openPage.updateRequestedAt" tone="accent">{{ t("knowledge.updateRequested") }}</UiLabel>
        </div>
        <p v-if="openPage?.updateRequestedAt" class="page-panel__question">{{ t("knowledge.pageRequestedReason") }}</p>
        <div class="page-panel__actions">
          <UiButton
            size="sm"
            :icon="PhSparkle"
            :loading="requesting"
            :disabled="Boolean(openPage?.updateRequestedAt)"
            :disabled-reason="t('knowledge.pageRequestedReason')"
            @click="requestUpdate"
            >{{
              openPage?.updateRequestedAt ? t("knowledge.pageRequested") : t("knowledge.askAgentToUpdate")
            }}</UiButton
          >
          <UiButton size="sm" :icon="PhPencilSimple" :disabled="viewingOlder" @click="editorOpen = true">{{
            t("knowledge.editedByHand")
          }}</UiButton>
          <KnowledgePageDownloadButton
            v-if="openPage"
            :project-name="project?.name ?? openPage.projectId"
            :source-titles="sourceTitles"
          />
          <UiButton
            v-if="previousVersionId && shown"
            size="sm"
            :icon="PhGitDiff"
            :aria-pressed="comparing"
            @click="comparing = !comparing"
            >{{ comparing ? t("knowledge.closeComparison") : t("knowledge.compareWithPrevious") }}</UiButton
          >
          <UiButton
            v-if="deletable"
            size="sm"
            variant="danger"
            :icon="PhTrash"
            :loading="deleting"
            @click="deletePage"
            >{{ t("knowledge.deleteKnowledgePage") }}</UiButton
          >
        </div>
      </UiSidePanelHeader>
    </template>

    <div ref="topMark"></div>

    <UiFlash v-if="viewingOlder" :tone="shownVersionUnavailable ? 'danger' : 'accent'">
      {{
        shownVersionUnavailable
          ? t("knowledge.versionUnavailable")
          : t("knowledge.viewingVersion", { shownVersion: shownNumber })
      }}
      <template #actions
        ><UiButton size="sm" @click="pagesStore.showVersion(null)">{{
          t("knowledge.backToCurrentVersion")
        }}</UiButton></template
      >
    </UiFlash>

    <KnowledgePageLimitNotice v-if="!viewingOlder && openPage" :sections="openPage.sections" />

    <UiSkeleton v-if="shownVersionLoading || previousVersionLoading" variant="text" :count="4" />

    <KnowledgePageDiff
      v-if="comparing && previousVersion && shown"
      :previous-version="previousVersion.version"
      :previous-title="previousVersion.title"
      :current-title="shown.title"
      :previous="previousVersion.sections"
      :current="shown.sections"
    />

    <section
      v-for="({ section, blocks }, index) in visibleSections"
      :key="`${index}-${section.heading}`"
      class="page-panel__section"
    >
      <!-- Focusable only by script: where a search result opens. -->
      <h3 tabindex="-1" :data-section-index="index" :data-autofocus="sectionTarget?.index === index || undefined">
        {{ section.heading }}
      </h3>
      <div v-if="blocks.length > 0" class="page-panel__text">
        <template v-for="(block, blockIndex) in blocks" :key="blockIndex">
          <component :is="block.ordered ? 'ol' : 'ul'" v-if="block.kind === 'list'" :start="block.start">
            <li v-for="(entry, entryIndex) in block.items" :key="entryIndex">{{ entry }}</li>
          </component>
          <p v-else :class="{ 'page-panel__insufficient': block.text === KNOWLEDGE_PAGE_INSUFFICIENT }">
            {{ block.text }}
          </p>
        </template>
      </div>
      <UiFlash
        v-if="reviewSourcesForHeading(section.heading).length > 0"
        tone="danger"
        :title="t('knowledge.theseSourcesChangedAfterThe')"
      >
        <div class="page-panel__review-list">
          <div v-for="source in reviewSourcesForHeading(section.heading)" :key="source.sourceSessionId">
            <UiButton
              size="sm"
              variant="invisible"
              :icon="PhArrowSquareOut"
              @click="openSource(source.sourceSessionId)"
              >{{ source.title }}</UiButton
            >
            <span>{{
              source.reasons.map((reason) => knowledgePageReviewReasonLabels[reason]).join(t("knowledge.semicolon"))
            }}</span>
          </div>
        </div>
      </UiFlash>
      <KnowledgePageSources
        v-if="section.sourceSessionIds.length > 0"
        :session-ids="section.sourceSessionIds"
        :titles="sourceTitles"
        @open="openSource"
      />
    </section>

    <section class="page-panel__history" aria-labelledby="knowledge-page-history-title">
      <h3 id="knowledge-page-history-title">
        <PhClockCounterClockwise :size="18" aria-hidden="true" /> {{ t("knowledge.versionHistory") }}
      </h3>
      <UiSkeleton v-if="versionsLoading" variant="text" :count="3" />
      <UiFlash v-else-if="versionsError" tone="danger">{{ versionsError }}</UiFlash>
      <ol v-else class="page-panel__versions">
        <li v-for="version in versions" :key="version.id">
          <button
            type="button"
            class="page-panel__version"
            :aria-current="
              (shownVersionId ?? undefined) === version.id || (!viewingOlder && version.version === openPage?.version)
                ? 'true'
                : undefined
            "
            @click="pagesStore.showVersion(version.id)"
          >
            <strong>{{ t("knowledge.version", { version: version.version }) }}</strong>
            <span>{{ authorLabels[version.author] }}</span>
            <time :datetime="version.createdAt" :title="formatDate(version.createdAt)">{{
              formatRelative(version.createdAt)
            }}</time>
          </button>
        </li>
      </ol>
      <UiFlash v-if="olderVersionsError" tone="danger">{{ olderVersionsError }}</UiFlash>
      <UiButton
        v-if="hasOlderVersions && !versionsLoading"
        size="sm"
        :loading="olderVersionsLoading"
        @click="pagesStore.loadOlderVersions()"
        >{{ t("knowledge.loadOlderVersions") }}</UiButton
      >
    </section>

    <KnowledgePageEditorDialog :open="editorOpen" :page="openPage" @close="editorOpen = false" />
  </UiSidePanel>
</template>

<style scoped>
.page-panel__question {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.page-panel__meta,
.page-panel__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.page-panel__section {
  padding-block: var(--space-3);
  border-bottom: 1px solid var(--border-muted);
}

.page-panel__section h3,
.page-panel__history h3 {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-md);
  font-weight: 600;
}

.page-panel__text {
  display: grid;
  gap: var(--space-2);
  max-width: 72ch;
  margin-top: var(--space-1);
  font-size: var(--text-sm);
  line-height: 1.7;
}

.page-panel__text p,
.page-panel__text ul,
.page-panel__text ol {
  margin: 0;
}

.page-panel__text ul,
.page-panel__text ol {
  padding-inline-start: var(--space-6);
}

.page-panel__review-list {
  display: grid;
  gap: var(--space-1);
}

.page-panel__review-list > div {
  display: grid;
  gap: var(--space-1);
  justify-items: start;
}

.page-panel__insufficient {
  color: var(--fg-muted);
  font-style: italic;
}

.page-panel__history {
  padding-block: var(--space-4);
}

.page-panel__versions {
  display: grid;
  gap: var(--space-1);
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
}

.page-panel__version {
  display: flex;
  width: 100%;
  gap: var(--space-3);
  align-items: baseline;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-muted);
  border-radius: var(--radius);
  background: none;
  color: var(--fg);
  font: inherit;
  font-size: var(--text-sm);
  text-align: start;
  cursor: pointer;
}

.page-panel__version[aria-current="true"] {
  border-color: var(--accent);
}

.page-panel__version span,
.page-panel__version time {
  color: var(--fg-muted);
}

.page-panel__version time {
  margin-inline-start: auto;
}
</style>
