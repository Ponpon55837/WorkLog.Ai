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
  PhDownloadSimple,
  PhGitDiff,
  PhPencilSimple,
  PhTrash,
} from "@phosphor-icons/vue";
import { isDefaultKnowledgePageSlug, KNOWLEDGE_PAGE_INSUFFICIENT, type ProjectRecord } from "@work-intelligence/core";
import { useKnowledgePageDownload } from "../../composables/useKnowledgePageDownload";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useToast } from "../../composables/useToast";
import { useKnowledgePagesStore } from "../../stores/knowledge-pages";
import { useSessionsStore } from "../../stores/sessions";
import { errorMessage } from "../../utils/format";
import { pageTextBlocks } from "../../utils/knowledge-page-text";
import { knowledgePageReviewReasonLabels, knowledgePageStatusVisual } from "../../utils/status";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import KnowledgePageHistory from "./KnowledgePageHistory.vue";
import RecordFacts from "./RecordFacts.vue";
import { knowledgePageFacts } from "../../utils/record-facts";
import KnowledgePageDiff from "./KnowledgePageDiff.vue";
import KnowledgePageLimitNotice from "./KnowledgePageLimitNotice.vue";
import KnowledgePageSources from "./KnowledgePageSources.vue";
import ReaderTools from "./ReaderTools.vue";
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
  /** The place in the side column for the right end of the toolbar. */
  toolsTarget?: HTMLElement | null;
}>();
const emit = defineEmits<{ previous: []; next: []; back: []; edit: [] }>();

const pagesStore = useKnowledgePagesStore();
const {
  openPage,
  sectionTarget,
  versions,
  sources,
  shownVersionId,
  shownVersion,
  shownVersionLoading,
  shownVersionUnavailable,
  previousVersionId,
  previousVersion,
  previousVersionLoading,
  comparing,
} = storeToRefs(pagesStore);
const sessionsStore = useSessionsStore();
const { showToast } = useToast();
const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
const pageDownload = useKnowledgePageDownload();

const requesting = ref(false);
const deleting = ref(false);
const root = useTemplateRef<HTMLElement>("root");
const history = useTemplateRef<InstanceType<typeof KnowledgePageHistory>>("history");

const project = computed(() => props.projects.find((item) => item.id === openPage.value?.projectId));
const deletable = computed(() => Boolean(openPage.value && !isDefaultKnowledgePageSlug(openPage.value.slug)));
const viewingOlder = computed(() => shownVersionId.value !== null);
// The current version shows the listed page record; an older one shows its by-ID read, never the current text.
const shown = computed(() => (viewingOlder.value ? shownVersion.value : (openPage.value ?? undefined)));
const shownNumber = computed(
  () => versions.value.find((version) => version.id === shownVersionId.value)?.version ?? shownVersion.value?.version,
);
const facts = computed(() =>
  openPage.value
    ? knowledgePageFacts(openPage.value, project.value?.name ?? openPage.value.projectId, shown.value?.question ?? "")
    : [],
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
const menuItems = computed(() => [
  { value: "history" as const, label: t("knowledge.versionHistory"), icon: PhClockCounterClockwise },
  {
    value: "download" as const,
    label: pageDownload.label.value,
    icon: PhDownloadSimple,
    disabled: pageDownload.loading.value || Boolean(pageDownload.disabledReason.value),
    ...(pageDownload.disabledReason.value ? { description: pageDownload.disabledReason.value } : {}),
  },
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

async function downloadPage(): Promise<void> {
  const page = openPage.value;
  if (page) await pageDownload.download(project.value?.name ?? page.projectId, sourceTitles.value);
}

function onMenu(value: "history" | "download" | "delete"): void {
  if (value === "history") void history.value?.reveal();
  else if (value === "download") void downloadPage();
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
    <div class="page-reader__toolbar" data-reader-bar role="toolbar" :aria-label="t('knowledge.recordActions')">
      <UiIconButton v-if="backable" :icon="PhArrowLeft" :label="t('knowledge.backToList')" @click="emit('back')" />
      <UiButton
        size="sm"
        :loading="requesting"
        :disabled="Boolean(openPage?.updateRequestedAt)"
        :disabled-reason="t('knowledge.pageRequestedReason')"
        @click="requestUpdate"
        >{{ openPage?.updateRequestedAt ? t("knowledge.pageRequested") : t("knowledge.askAgentToUpdate") }}</UiButton
      >
      <ReaderTools :target="toolsTarget" :label="t('knowledge.recordActions')">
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
          :icon="PhGitDiff"
          :label="comparing ? t('knowledge.closeComparison') : t('knowledge.compareWithPrevious')"
          :aria-pressed="comparing"
          :disabled="!previousVersionId || !shown"
          @click="comparing = !comparing"
        />
        <UiActionMenu
          icon-only
          :icon="PhDotsThreeVertical"
          icon-weight="bold"
          :label="t('knowledge.more')"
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
        <UiIconButton
          :icon="PhCaretDown"
          :label="t('knowledge.nextRecord')"
          :disabled="!hasNext"
          @click="emit('next')"
        />
        <ReaderFullButton />
      </ReaderTools>
    </div>

    <h2 class="page-reader__title">{{ shown?.title }}</h2>
    <div v-if="openPage" class="page-reader__meta">
      <StatusLabel
        v-if="openPage.status !== 'has_new_data' && openPage.status !== 'fresh'"
        :status="knowledgePageStatusVisual[openPage.status]"
      />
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

    <RecordFacts :facts="facts" placement="under" />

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
    <KnowledgePageHistory ref="history" />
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
  min-height: calc(var(--space-8) + 2 * var(--space-2));
  margin: calc(-1 * var(--space-4)) 0 0;
  padding: var(--space-2) 0;
  background: var(--bg-surface);
}

.page-reader__position {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.page-reader__title {
  font-size: var(--text-2xl);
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

.page-reader__meta:empty {
  display: none;
}

.page-reader__section {
  padding-block: var(--space-3);
}

.page-reader__section h3 {
  font-size: var(--text-lg);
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
</style>
