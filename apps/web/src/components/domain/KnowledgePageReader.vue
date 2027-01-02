<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { storeToRefs } from "pinia";
import {
  PhArrowSquareOut,
  PhClockCounterClockwise,
  PhDotsThreeVertical,
  PhDownloadSimple,
  PhGitDiff,
  PhPencilSimple,
  PhTrash,
  PhWarning,
} from "@phosphor-icons/vue";
import {
  isDefaultKnowledgePageSlug,
  KNOWLEDGE_PAGE_INSUFFICIENT,
  type KnowledgePageReviewSource,
  type ProjectRecord,
} from "@work-intelligence/core";
import { useKnowledgePageDownload } from "../../composables/useKnowledgePageDownload";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useToast } from "../../composables/useToast";
import { useKnowledgePagesStore } from "../../stores/knowledge-pages";
import { useSessionsStore } from "../../stores/sessions";
import { errorMessage } from "../../utils/format";
import { pageTextBlocks } from "../../utils/knowledge-page-text";
import { knowledgePageTitle } from "../../utils/knowledge-page-words";
import { knowledgePageReviewReasonLabels, knowledgePageStatusVisual } from "../../utils/status";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import KnowledgePageHistory from "./KnowledgePageHistory.vue";
import RecordFacts from "./RecordFacts.vue";
import ReaderBackButton from "../layout/ReaderBackButton.vue";
import { knowledgePageFacts, knowledgePageUpkeepFacts } from "../../utils/record-facts";
import KnowledgePageDiff from "./KnowledgePageDiff.vue";
import KnowledgePageLimitNotice from "./KnowledgePageLimitNotice.vue";
import KnowledgePageSources from "./KnowledgePageSources.vue";
import ReaderTools from "./ReaderTools.vue";
import StatusLabel from "./StatusLabel.vue";
import UiStepButtons from "../ui/UiStepButtons.vue";
import { t } from "../../i18n";

const props = defineProps<{
  recordId: string;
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
const shownTitle = computed(() => (shown.value ? titleOf(shown.value) : ""));
const shownNumber = computed(
  () => versions.value.find((version) => version.id === shownVersionId.value)?.version ?? shownVersion.value?.version,
);
const facts = computed(() =>
  openPage.value
    ? [
        ...knowledgePageFacts(openPage.value, project.value?.name ?? openPage.value.projectId),
        ...knowledgePageUpkeepFacts(openPage.value, shown.value?.question ?? ""),
      ]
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
    for (const source of section.sources) titles.set(source.sourceSessionId, reviewSourceTitle(source));
  }
  return titles;
});
/** What to know before relying on the page, the most pressing first. */
const notes = computed(() => {
  const page = openPage.value;
  if (!page) return [];
  return [
    ...(page.unreadable?.includes("sections")
      ? [{ text: t("knowledge.sectionsUnreadable"), hint: undefined, testid: "knowledge-page-unreadable" }]
      : []),
    ...(page.unreadable?.includes("reviewBasis")
      ? [{ text: t("knowledge.reviewBasisUnreadable"), hint: undefined, testid: "knowledge-page-basis-unreadable" }]
      : []),
    ...(page.updateRequestedAt
      ? [{ text: t("knowledge.pageRequestedReason"), hint: undefined, testid: "knowledge-page-requested" }]
      : []),
    ...(page.newSessionCount > 0
      ? [
          {
            text: t("knowledge.pageHasNewWork", { count: page.newSessionCount }),
            hint: undefined,
            testid: "knowledge-page-new-work",
          },
        ]
      : []),
    ...(page.reviewSections
      ? [
          {
            text: t("knowledge.pageSourcesChanged"),
            hint: t("knowledge.sectionsToCheck", {
              value: page.reviewSections.map((section) => section.heading).join(t("common.listSeparator")),
            }),
            testid: "knowledge-page-review",
          },
        ]
      : []),
  ];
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

function titleOf(version: { title: string }): string {
  return knowledgePageTitle(version.title, openPage.value?.slug);
}

function reviewSourceTitle(source: KnowledgePageReviewSource): string {
  return source.reasons.includes("source_missing") ? t("knowledge.sourceNotAccessible") : source.title;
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
  <article
    ref="root"
    class="page-reader"
    data-testid="knowledge-page-reader"
    :data-subject="recordId"
    :aria-label="t('common.knowledgePages')"
  >
    <div class="page-reader__toolbar" data-reader-bar role="toolbar" :aria-label="t('knowledge.recordActions')">
      <ReaderBackButton v-if="backable" :label="t('knowledge.backToList')" @click="emit('back')" />
      <UiButton
        size="sm"
        :loading="requesting"
        :disabled="Boolean(openPage?.updateRequestedAt)"
        :disabled-reason="t('knowledge.pageRequestedReason')"
        @click="requestUpdate"
        >{{ openPage?.updateRequestedAt ? t("knowledge.pageRequested") : t("knowledge.askAgentToUpdate") }}</UiButton
      >
      <ReaderTools>
        <span class="reader-position">
          <template v-if="position > 0">{{ t("attention.position", { index: position, total }) }}</template>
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
        <UiStepButtons
          :previous-label="t('knowledge.previousRecord')"
          :next-label="t('knowledge.nextRecord')"
          :has-previous="hasPrevious"
          :has-next="hasNext"
          @previous="emit('previous')"
          @next="emit('next')"
        />
        <ReaderFullButton />
      </ReaderTools>
    </div>

    <h2 class="reader-title">{{ shownTitle }}</h2>
    <template v-if="openPage && !viewingOlder">
      <StatusLabel
        v-if="openPage.status !== 'has_new_data' && openPage.status !== 'fresh'"
        class="page-reader__status"
        :status="knowledgePageStatusVisual[openPage.status]"
      />
      <p v-for="note in notes" :key="note.text" class="reader-caution" :title="note.hint" :data-testid="note.testid">
        <PhWarning :size="18" aria-hidden="true" /><span>{{ note.text }}</span>
      </p>
      <KnowledgePageLimitNotice :sections="openPage.sections" brief />
    </template>

    <UiFlash v-if="viewingOlder" class="page-reader__flash" :tone="shownVersionUnavailable ? 'danger' : 'accent'">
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

    <UiSkeleton v-if="shownVersionLoading || previousVersionLoading" variant="text" :count="4" />

    <KnowledgePageDiff
      v-if="comparing && previousVersion && shown"
      :previous-version="previousVersion.version"
      :previous-title="titleOf(previousVersion)"
      :current-title="shownTitle"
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
      <div v-if="blocks.length > 0" class="reader-text page-reader__text">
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
        class="page-reader__flash"
        tone="danger"
        :title="t('knowledge.theseSourcesChangedAfterThe')"
      >
        <div class="page-reader__review-list">
          <div v-for="source in reviewSourcesForHeading(section.heading)" :key="source.sourceSessionId">
            <UiButton size="sm" variant="link" :icon="PhArrowSquareOut" @click="openSource(source.sourceSessionId)">{{
              reviewSourceTitle(source)
            }}</UiButton>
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
    <div class="reader-folds"><KnowledgePageHistory ref="history" /></div>
    <RecordFacts :facts="facts" placement="under" />
  </article>
</template>

<style scoped>
.page-reader__toolbar {
  position: sticky;
  top: calc(-1 * var(--space-4));
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  margin: calc(-1 * var(--space-4)) 0 var(--space-3);
  background: var(--bg-surface);
}

.page-reader__status {
  margin-top: var(--space-3);
}

.page-reader__flash {
  margin-top: var(--space-4);
}

.page-reader__section {
  margin-top: var(--space-8);
}

.page-reader__section h3 {
  margin: 0 0 var(--space-2);
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.3;
}

.page-reader__text {
  display: grid;
  gap: var(--space-4);
  overflow-wrap: anywhere;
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
