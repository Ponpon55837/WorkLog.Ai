<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { storeToRefs } from "pinia";
import {
  PhArrowLeft,
  PhArrowSquareOut,
  PhCaretDown,
  PhCaretUp,
  PhClockCounterClockwise,
  PhDotsThreeVertical,
  PhGitDiff,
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
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import KnowledgePageDiff from "./KnowledgePageDiff.vue";
import KnowledgePageDownloadButton from "./KnowledgePageDownloadButton.vue";
import KnowledgePageLimitNotice from "./KnowledgePageLimitNotice.vue";
import KnowledgePageSources from "./KnowledgePageSources.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

const props = defineProps<{
  projects: readonly ProjectRecord[];
  /** Where the page stands in the list, from 1; 0 when the list does not hold it. */
  position: number;
  total: number;
  hasPrevious: boolean;
  hasNext: boolean;
  /** The editor is open, so a section asked for must not take the focus. */
  editing?: boolean;
  /** The list is out of sight, so the toolbar offers the way back. */
  backable?: boolean;
}>();
const emit = defineEmits<{ previous: []; next: []; back: []; edit: [] }>();

const authorLabels = { agent: "Agent", web: t("knowledge.editedByHand") } as const;

const pagesStore = useKnowledgePagesStore();
const {
  openPage,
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

const requesting = ref(false);
const deleting = ref(false);
const root = useTemplateRef<HTMLElement>("root");
const historyFold = useTemplateRef<InstanceType<typeof UiDisclosure>>("historyFold");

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
const menuItems = computed(() => [
  { value: "history" as const, label: t("knowledge.versionHistory"), icon: PhClockCounterClockwise },
  ...(deletable.value
    ? [
        {
          value: "delete" as const,
          label: t("knowledge.deleteKnowledgePage"),
          icon: PhTrash,
          tone: "danger" as const,
        },
      ]
    : []),
]);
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

function openSource(sessionId: string): void {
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
    root.value?.scrollIntoView({ block: "start" });
    return;
  }
  const heading = root.value?.querySelector<HTMLElement>(`[data-section-index="${index}"]`);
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

function revealHistory(): void {
  const details = historyFold.value?.$el as HTMLDetailsElement | undefined;
  if (!details) return;
  details.open = true;
  details.scrollIntoView({ block: "nearest" });
  details.querySelector("summary")?.focus({ preventScroll: true });
}

function onMenu(value: "history" | "delete"): void {
  if (value === "history") revealHistory();
  else void deletePage();
}

watch(
  sectionTarget,
  (target) => {
    if (target && !props.editing) void openAt(target.index);
  },
  { immediate: true, flush: "post" },
);

defineExpose({ openAt });
</script>

<template>
  <article ref="root" class="page-reader" data-testid="knowledge-page-reader" :aria-label="t('common.knowledgePages')">
    <div class="page-reader__toolbar" role="toolbar" :aria-label="t('knowledge.recordActions')">
      <UiIconButton v-if="backable" :icon="PhArrowLeft" :label="t('knowledge.backToList')" @click="emit('back')" />
      <UiButton
        size="sm"
        :icon="PhSparkle"
        :loading="requesting"
        :disabled="Boolean(openPage?.updateRequestedAt)"
        :disabled-reason="t('knowledge.pageRequestedReason')"
        @click="requestUpdate"
        >{{ openPage?.updateRequestedAt ? t("knowledge.pageRequested") : t("knowledge.askAgentToUpdate") }}</UiButton
      >
      <span class="page-reader__position">
        <template v-if="position > 0">{{ t("knowledge.recordPosition", { position, total }) }}</template>
      </span>
      <UiIconButton
        :icon="PhPencilSimple"
        :label="t('knowledge.editedByHand')"
        :disabled="viewingOlder"
        @click="emit('edit')"
      />
      <UiIconButton
        v-if="previousVersionId && shown"
        :icon="PhGitDiff"
        :label="comparing ? t('knowledge.closeComparison') : t('knowledge.compareWithPrevious')"
        :aria-pressed="comparing"
        @click="comparing = !comparing"
      />
      <KnowledgePageDownloadButton
        v-if="openPage"
        :project-name="project?.name ?? openPage.projectId"
        :source-titles="sourceTitles"
      />
      <UiActionMenu
        icon-only
        :icon="PhDotsThreeVertical"
        icon-weight="bold"
        :label="t('knowledge.more')"
        variant="button"
        align="end"
        :loading="deleting"
        :items="menuItems"
        @select="onMenu"
      />
      <UiIconButton
        :icon="PhCaretUp"
        :label="t('knowledge.previousRecord')"
        :disabled="!hasPrevious"
        @click="emit('previous')"
      />
      <UiIconButton :icon="PhCaretDown" :label="t('knowledge.nextRecord')" :disabled="!hasNext" @click="emit('next')" />
    </div>

    <h2 class="page-reader__title">{{ shown?.title }}</h2>
    <p class="page-reader__question">{{ shown?.question }}</p>
    <div v-if="openPage" class="page-reader__meta">
      <StatusLabel :status="knowledgePageStatusVisual[openPage.status]" />
      <UiLabel v-if="openPage.needsReview" tone="danger">{{ t("knowledge.citedSourcesNeedChecking") }}</UiLabel>
      <UiLabel v-if="openPage.newSessionCount > 0" tone="accent">{{
        t("knowledge.newSessionsToAssessCount", { newSessionCount: openPage.newSessionCount })
      }}</UiLabel>
      <UiLabel v-if="openPage.updateRequestedAt" tone="accent">{{ t("knowledge.updateRequested") }}</UiLabel>
    </div>
    <p v-if="openPage?.updateRequestedAt" class="page-reader__question">{{ t("knowledge.pageRequestedReason") }}</p>
    <p v-if="openPage?.needsReview && !viewingOlder" class="page-reader__question">
      {{
        t("knowledge.sectionsToCheck", {
          value: openPage.reviewSections?.map((section) => section.heading).join(t("common.listSeparator")),
        })
      }}
    </p>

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
      class="page-reader__section"
    >
      <!-- Focusable only by script: where a search result opens. -->
      <h3 tabindex="-1" :data-section-index="index">
        {{ section.heading }}
      </h3>
      <div v-if="blocks.length > 0" class="page-reader__text">
        <template v-for="(block, blockIndex) in blocks" :key="blockIndex">
          <component :is="block.ordered ? 'ol' : 'ul'" v-if="block.kind === 'list'" :start="block.start">
            <li v-for="(entry, entryIndex) in block.items" :key="entryIndex">{{ entry }}</li>
          </component>
          <p v-else :class="{ 'page-reader__insufficient': block.text === KNOWLEDGE_PAGE_INSUFFICIENT }">
            {{ block.text }}
          </p>
        </template>
      </div>
      <UiFlash
        v-if="reviewSourcesForHeading(section.heading).length > 0"
        tone="danger"
        :title="t('knowledge.theseSourcesChangedAfterThe')"
      >
        <div class="page-reader__review-list">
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

    <UiDisclosure
      ref="historyFold"
      class="page-reader__history"
      :icon="PhClockCounterClockwise"
      :title="t('knowledge.versionHistory')"
      :count="versionsLoading || hasOlderVersions ? undefined : versions.length"
    >
      <UiSkeleton v-if="versionsLoading" variant="text" :count="3" />
      <UiFlash v-else-if="versionsError" tone="danger">{{ versionsError }}</UiFlash>
      <ol v-else class="page-reader__versions">
        <li v-for="version in versions" :key="version.id">
          <button
            type="button"
            class="page-reader__version"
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
    </UiDisclosure>
  </article>
</template>

<style scoped>
.page-reader {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.page-reader__toolbar {
  position: sticky;
  top: calc(-1 * var(--space-4));
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  margin: calc(-1 * var(--space-4)) 0 0;
  padding: var(--space-2) 0;
  background: var(--bg-surface);
}

.page-reader__position {
  margin-inline: auto 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.page-reader__title {
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.page-reader__question {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.page-reader__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.page-reader__section {
  padding-block: var(--space-3);
  border-bottom: 1px solid var(--border-muted);
}

.page-reader__section h3 {
  font-size: var(--text-md);
  font-weight: 600;
}

.page-reader__text {
  display: grid;
  gap: var(--space-2);
  max-width: 72ch;
  margin-top: var(--space-1);
  font-size: var(--text-sm);
  line-height: 1.7;
}

.page-reader__text p,
.page-reader__text ul,
.page-reader__text ol {
  margin: 0;
}

.page-reader__text ul,
.page-reader__text ol {
  padding-inline-start: var(--space-6);
}

.page-reader__review-list {
  display: grid;
  gap: var(--space-1);
}

.page-reader__review-list > div {
  display: grid;
  gap: var(--space-1);
  justify-items: start;
}

.page-reader__insufficient {
  color: var(--fg-muted);
  font-style: italic;
}

.page-reader__history {
  margin-top: var(--space-4);
}

.page-reader__versions {
  display: grid;
  gap: var(--space-1);
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
}

.page-reader__version {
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

.page-reader__version[aria-current="true"] {
  border-color: var(--accent);
}

.page-reader__version span,
.page-reader__version time {
  color: var(--fg-muted);
}

.page-reader__version time {
  margin-inline-start: auto;
}
</style>
