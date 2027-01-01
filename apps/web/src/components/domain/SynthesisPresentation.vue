<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  PhArrowCounterClockwise,
  PhDotsThreeVertical,
  PhPencilSimple,
  PhPushPinSimple,
  PhPushPinSimpleSlash,
  PhEyeSlash,
  PhWarning,
} from "@phosphor-icons/vue";
import {
  blockSourceNoticesOf,
  cloneReportPresentationState,
  emptyReportPresentation,
  projectReportSummary,
  reportWorkStands,
  reportWorksReading,
  type ReportSectionKey,
  type ProjectedReportSection,
  type ReportSummary,
  type WorkSessionRecord,
} from "@work-intelligence/core";
import { confirmAction } from "../../composables/useConfirm";
import { useFirstNewRow } from "../../composables/useFirstNewRow";
import { useReportPresentationStore } from "../../stores/report-presentation";
import { useReportsStore } from "../../stores/reports";
import { errorMessage, formatDate } from "../../utils/format";
import { listCount } from "../../utils/list-count";
import { noticesByReason, sourceReasonKeys } from "../../utils/report-sources";
import { synthesisParts } from "../../utils/report-works";
import { unreadableNote } from "../../utils/unreadable";
import type { MessageKey } from "../../i18n";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiLoadMore from "../ui/UiLoadMore.vue";
import ReportBlockEditor from "./ReportBlockEditor.vue";
import ReportWorkNotes from "./ReportWorkNotes.vue";
import ReportWorksLayout from "./ReportWorksLayout.vue";
import ReportWorkState from "./ReportWorkState.vue";
import ReportWorkTrace from "./ReportWorkTrace.vue";
import SynthesisBlock from "./SynthesisBlock.vue";
import { locale, t } from "../../i18n";

const props = defineProps<{
  summary: ReportSummary;
  /** The report's Sessions, which name the cited ones. */
  sessions: readonly WorkSessionRecord[];
  /** Off while the raw version is read: the adjustment history stays, the synthesis text hides. */
  showBody: boolean;
}>();
const emit = defineEmits<{ openSources: [sessionIds: string[], startId?: string] }>();
defineSlots<{ between(): unknown }>();
const presentation = useReportPresentationStore();
const { data, state, error, saving, loading, history, historyTotal, historyHasMore, historyLoadingMore, historyError } =
  storeToRefs(presentation);
const reports = useReportsStore();
const editor = ref<InstanceType<typeof ReportBlockEditor> | null>(null);
const actionError = ref("");
const executiveExpanded = ref(false);
const controls = ref<HTMLElement | null>(null);
const revisions = ref<HTMLElement | null>(null);
const newRevisions = useFirstNewRow(
  () => history.value.map((item) => String(item.revision)),
  (revision) => revisions.value?.querySelector<HTMLElement>(`[data-revision="${revision}"]`)?.focus(),
);
/** The stored parts of the report and of its arrangement that cannot be read. */
const unreadable = computed(() =>
  unreadableNote([...(props.summary.unreadable ?? []), ...(data.value?.unreadable ?? [])]),
);
const keys: Record<ReportSectionKey, MessageKey> = {
  themes: "reports.theme",
  highlights: "reports.keyOutcomes",
  verification: "common.verification",
  comparison: "reports.compare",
  risks: "reports.risksAndLimits",
  decisions: "common.decisions",
  nextSteps: "common.statusOpenItems",
};
const blockNoticesOf = computed(() => blockSourceNoticesOf(data.value?.sources ?? []));
const sessionsById = computed(() => new Map(props.sessions.map((session) => [session.id, session])));
const revisionsListed = computed(() =>
  listCount({ listed: history.value.length, total: historyTotal.value, complete: !historyHasMore.value }),
);
const executiveIsLong = computed(() => props.summary.executiveSummary.length > 320);
const sections = computed(() => projectReportSummary(props.summary, state.value));
/** Only for a report written by work. */
const reading = computed(() => {
  const facts = data.value?.works;
  if (!facts) return null;
  const line = (value: string) => value.replace(/\s+/g, " ").trim();
  return reportWorksReading({ summary: props.summary, state: state.value, facts, locale: locale.value, line });
});
const works = computed(() => new Map(reading.value?.works.map((entry) => [entry.block.ordinal, entry])));
const parts = computed(() => synthesisParts(sections.value, reading.value));
const modified = computed(
  () => state.value.pinned.length + state.value.hidden.length + state.value.overrides.length > 0,
);

function options(section: ProjectedReportSection) {
  const key = section.key;
  const many = section.blocks.length > 1;
  return [
    state.value.pinned.includes(key)
      ? { value: "pin", label: t("presentation.unpin"), icon: PhPushPinSimpleSlash }
      : { value: "pin", label: t("presentation.pin"), icon: PhPushPinSimple },
    ...section.blocks.map((block) => ({
      value: `edit:${block.ordinal}`,
      label: many ? t("presentation.edit", { title: block.title }) : t("presentation.editText"),
      icon: PhPencilSimple,
    })),
    { value: "hide", label: t("presentation.hide"), icon: PhEyeSlash },
    ...section.blocks
      .filter((block) => block.edited)
      .map((block) => ({
        value: `reset:${block.ordinal}`,
        label: many ? t("presentation.restoreOriginal", { title: block.title }) : t("presentation.restoreBlock"),
        icon: PhArrowCounterClockwise,
      })),
  ];
}
function loadMoreRevisions(): void {
  newRevisions.expect();
  void presentation.loadMoreHistory();
}
async function saveState(next: typeof state.value): Promise<void> {
  const current = data.value;
  if (!current) return;
  actionError.value = "";
  try {
    await presentation.save({ summaryId: props.summary.id, expectedRevision: current.revision, state: next });
  } catch (e) {
    actionError.value = errorMessage(e, t("presentation.saveFailed"));
  }
}
async function change(key: ReportSectionKey, action: string): Promise<void> {
  if (!data.value || saving.value) return;
  const [verb, ordinal] = action.split(":");
  if (verb === "edit") return edit(key, Number(ordinal));
  const next = cloneReportPresentationState(data.value.state);
  if (action === "pin")
    next.pinned = next.pinned.includes(key) ? next.pinned.filter((item) => item !== key) : [...next.pinned, key];
  if (action === "hide") next.hidden = [...next.hidden, key];
  if (action === "restore") next.hidden = next.hidden.filter((item) => item !== key);
  if (verb === "reset")
    next.overrides = next.overrides.filter((item) => item.section !== key || item.ordinal !== Number(ordinal));
  await saveState(next);
  if (action === "hide") {
    await nextTick();
    controls.value?.querySelector<HTMLButtonElement>("button")?.focus();
  }
}
async function reload(): Promise<void> {
  actionError.value = "";
  await presentation.reload();
}
async function reset(): Promise<void> {
  if (
    saving.value ||
    !data.value ||
    !(await confirmAction({
      title: t("presentation.reset"),
      message: t("presentation.resetConfirm"),
      confirmLabel: t("presentation.reset"),
      cancelLabel: t("common.cancel"),
      danger: true,
    }))
  )
    return;
  await saveState(emptyReportPresentation());
}
function edit(section: ReportSectionKey, ordinal: number): void {
  if (!data.value) return;
  reports.selectReportSynthesisVersion(props.summary);
  editor.value?.open(props.summary, section, ordinal, data.value);
}
watch(
  () => props.summary.id,
  (id) => {
    presentation.setSummary(id);
    actionError.value = "";
    executiveExpanded.value = false;
  },
  { immediate: true },
);
onBeforeUnmount(() => presentation.setSummary(""));
</script>
<template>
  <div
    class="synthesis-presentation"
    role="region"
    :aria-label="t('presentation.title')"
    data-testid="synthesis-presentation"
  >
    <UiFlash v-if="error || actionError" tone="danger"
      >{{ error || actionError }} <UiButton size="sm" @click="reload">{{ t("common.retry") }}</UiButton></UiFlash
    >
    <UiDisclosure
      v-if="data"
      flat
      heading
      :title="t('presentation.history')"
      :count="revisionsListed.count"
      data-testid="presentation-history"
    >
      <p v-if="!history.length" class="synthesis-presentation__muted">{{ t("presentation.neverAdjusted") }}</p>
      <ul v-else ref="revisions" class="synthesis-presentation__history">
        <li v-for="item in history" :key="item.revision" :data-revision="item.revision" tabindex="-1">
          {{ t("presentation.revision", { revision: item.revision }) }} · {{ formatDate(item.createdAt) }} · Web
        </li>
      </ul>
      <UiFlash v-if="historyError" tone="danger">{{ historyError }}</UiFlash>
      <UiLoadMore
        v-if="historyHasMore"
        name="presentation-history"
        :shown="history.length"
        :total="revisionsListed.count"
        :has-more="historyHasMore"
        :loading="historyLoadingMore"
        @more="loadMoreRevisions"
      />
    </UiDisclosure>
    <slot name="between" />
    <div :hidden="!showBody" class="synthesis-presentation__body">
      <UiSkeleton v-if="loading && !data" variant="text" :count="3" :label="t('presentation.loading')" />
      <p v-else-if="!data && !error">{{ t("presentation.unknown") }}</p>
      <div v-if="data">
        <p v-if="unreadable" class="reader-caution" data-testid="report-unreadable">
          <PhWarning :size="18" aria-hidden="true" />{{ unreadable }}
        </p>
        <p
          :id="`executive-${summary.id}`"
          class="synthesis-presentation__executive"
          :class="{ 'is-collapsed': executiveIsLong && !executiveExpanded }"
        >
          {{ summary.executiveSummary }}
        </p>
        <UiButton
          v-if="executiveIsLong"
          size="sm"
          :aria-expanded="executiveExpanded"
          :aria-controls="`executive-${summary.id}`"
          @click="executiveExpanded = !executiveExpanded"
        >
          {{ t(executiveExpanded ? "reports.collapseSummary" : "reports.expandSummary") }}
        </UiButton>
      </div>
      <ReportWorksLayout :reading="reading" @open-sources="(ids, startId) => emit('openSources', ids, startId)">
        <SynthesisBlock
          v-for="{ key, section, blocks, menu, heading, note } in data ? parts : []"
          :key="key"
          data-testid="synthesis-block"
          :data-section="section.key"
          :title="t(keys[section.key])"
          :blocks="blocks"
          :note="note"
          :sessions="sessionsById"
          @open-sources="(ids, startId) => emit('openSources', ids, startId)"
        >
          <template v-if="heading" #lead
            ><p class="synthesis-presentation__heading">{{ heading }}</p></template
          >
          <template v-if="menu" #actions
            ><PhPushPinSimple v-if="section.pinned" :size="16" aria-hidden="true" /><UiActionMenu
              v-if="data && !saving"
              :label="t('presentation.actions')"
              :header="t(keys[section.key])"
              :icon="PhDotsThreeVertical"
              icon-only
              align="end"
              size="sm"
              :items="options(section)"
              @select="change(section.key, $event)"
          /></template>
          <template #block-notices="{ block }">
            <p
              v-for="notice in noticesByReason(blockNoticesOf(block))"
              :key="notice.reason"
              class="synthesis-presentation__review"
              data-testid="synthesis-block-review"
            >
              <UiLabel tone="attention">{{ t("presentation.reviewBlock") }}</UiLabel>
              {{ t(sourceReasonKeys[notice.reason], { count: notice.sessionIds.length }) }}
              <UiButton
                v-if="notice.reason !== 'missing'"
                size="sm"
                variant="invisible"
                @click="emit('openSources', notice.sessionIds)"
                >{{ t("presentation.openSources") }}</UiButton
              >
            </p>
          </template>
          <template #labels="{ block }"
            ><UiLabel v-if="block.edited" tone="attention">{{ t("presentation.edited") }}</UiLabel></template
          >
          <template v-if="reading && section.key === 'highlights'" #state="{ block }"
            ><div class="synthesis-presentation__state">
              <ReportWorkState
                :work="works.get(block.ordinal!)!.work"
                :text="reportWorkStands(reading, works.get(block.ordinal!)!.work)"
              />
              <UiLabel v-if="works.get(block.ordinal!)!.work.later.length" tone="accent">{{
                t("reports.workChanged")
              }}</UiLabel>
            </div></template
          >
          <template v-if="reading && section.key === 'highlights'" #after-detail="{ block }"
            ><ReportWorkNotes :reading="reading" :entry="works.get(block.ordinal!)!"
          /></template>
          <template v-if="reading && section.key === 'highlights'" #trace="{ block }"
            ><ReportWorkTrace
              :reading="reading"
              :work="works.get(block.ordinal!)!.work"
              @open-sources="(ids, startId) => emit('openSources', ids, startId)"
          /></template>
        </SynthesisBlock>
      </ReportWorksLayout>
      <div v-if="modified" ref="controls" class="synthesis-presentation__controls" data-testid="report-adjusted">
        <span v-if="state.hidden.length" class="synthesis-presentation__muted">{{
          t("presentation.hidden", { count: state.hidden.length })
        }}</span>
        <UiButton v-for="key in state.hidden" :key="key" size="sm" :disabled="saving" @click="change(key, 'restore')">{{
          t("presentation.restore", { title: t(keys[key]) })
        }}</UiButton>
        <UiButton size="sm" variant="invisible" :disabled="saving" @click="reset">{{
          t("presentation.reset")
        }}</UiButton>
      </div>
    </div>
    <ReportBlockEditor ref="editor" :displayed-summary-id="summary.id" @open-sources="emit('openSources', $event)" />
  </div>
</template>
<style scoped>
.synthesis-presentation,
.synthesis-presentation__body {
  display: grid;
  gap: var(--space-4);
  min-width: 0;
}
.synthesis-presentation__body {
  gap: var(--space-8);
}
.synthesis-presentation > [data-testid="presentation-history"] {
  margin-bottom: calc(-1 * var(--space-3));
}
.synthesis-presentation__body[hidden] {
  display: none;
}
.synthesis-presentation__muted {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
.synthesis-presentation__executive {
  font-size: var(--text-lg);
  line-height: 1.8;
  overflow-wrap: anywhere;
}
.synthesis-presentation__executive.is-collapsed {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  overflow: hidden;
}
.synthesis-presentation__heading {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}
.synthesis-presentation__state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-2);
  margin-bottom: var(--space-1);
}
.synthesis-presentation__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) 0;
}
.synthesis-presentation__review {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.synthesis-presentation__history {
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--text-sm);
  color: var(--fg-muted);
}
</style>
