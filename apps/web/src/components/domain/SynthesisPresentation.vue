<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  PhClockCounterClockwise,
  PhDotsThreeVertical,
  PhPencilSimple,
  PhPushPinSimple,
  PhPushPinSimpleSlash,
  PhEyeSlash,
} from "@phosphor-icons/vue";
import {
  blockSourceNoticesOf,
  cloneReportPresentationState,
  emptyReportPresentation,
  projectReportSummary,
  type ReportSectionKey,
  type ReportSourceNotice,
  type ReportSourceReason,
  type ReportSummary,
} from "@work-intelligence/core";
import { confirmAction } from "../../composables/useConfirm";
import { useReportPresentationStore } from "../../stores/report-presentation";
import { useReportsStore } from "../../stores/reports";
import { errorMessage, formatDate } from "../../utils/format";
import type { MessageKey } from "../../i18n";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiLabel from "../ui/UiLabel.vue";
import ReportCopyButton from "./ReportCopyButton.vue";
import ReportBlockEditor from "./ReportBlockEditor.vue";
import SynthesisBlock from "./SynthesisBlock.vue";
import { t } from "../../i18n";

const props = defineProps<{ summary: ReportSummary; themeHint?: string }>();
const emit = defineEmits<{ openSources: [sessionIds: string[]] }>();
const presentation = useReportPresentationStore();
const { data, state, error, saving, loading, history, historyHasMore, historyLoadingMore, historyError } =
  storeToRefs(presentation);
const reports = useReportsStore();
const editor = ref<InstanceType<typeof ReportBlockEditor> | null>(null);
const actionError = ref("");
const executiveExpanded = ref(false);
const controls = ref<HTMLElement | null>(null);
const keys: Record<ReportSectionKey, MessageKey> = {
  themes: "reports.theme",
  highlights: "reports.keyOutcomes",
  verification: "common.verification",
  comparison: "reports.compare",
  risks: "reports.risksAndLimits",
  decisions: "common.decisions",
  nextSteps: "common.statusOpenItems",
};
const sourceReasonKeys: Record<ReportSourceReason, MessageKey> = {
  changed: "presentation.sourcesChanged",
  voided: "presentation.sourcesVoided",
  missing: "presentation.sourcesMissing",
  untracked: "presentation.sourcesUntracked",
  unknown: "presentation.sourcesUnknown",
};
const sourceNotices = computed(() => byReason(data.value?.sources ?? []));
const blockNoticesOf = computed(() => blockSourceNoticesOf(data.value?.sources ?? []));
const executiveIsLong = computed(() => props.summary.executiveSummary.length > 320);
const sections = computed(() => projectReportSummary(props.summary, state.value));
const modified = computed(
  () => state.value.pinned.length + state.value.hidden.length + state.value.overrides.length > 0,
);

function byReason(notices: readonly ReportSourceNotice[]) {
  const groups = new Map<ReportSourceReason, string[]>();
  for (const { sessionId, reason } of notices) {
    const ids = groups.get(reason);
    if (ids) ids.push(sessionId);
    else groups.set(reason, [sessionId]);
  }
  return [...groups].map(([reason, sessionIds]) => ({ reason, sessionIds }));
}
function options(key: ReportSectionKey) {
  return [
    state.value.pinned.includes(key)
      ? { value: "pin", label: t("presentation.unpin"), icon: PhPushPinSimpleSlash }
      : { value: "pin", label: t("presentation.pin"), icon: PhPushPinSimple },
    { value: "hide", label: t("presentation.hide"), icon: PhEyeSlash },
  ];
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
  const next = cloneReportPresentationState(data.value.state);
  if (action === "pin")
    next.pinned = next.pinned.includes(key) ? next.pinned.filter((item) => item !== key) : [...next.pinned, key];
  if (action === "hide") next.hidden = [...next.hidden, key];
  if (action === "restore") next.hidden = next.hidden.filter((item) => item !== key);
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
    <UiSkeleton v-if="loading && !data" variant="text" :count="3" :label="t('presentation.loading')" />
    <p v-else-if="!data && !error">{{ t("presentation.unknown") }}</p>
    <div v-if="data">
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
    <UiFlash v-for="notice in sourceNotices" :key="notice.reason" tone="attention">
      {{ t(sourceReasonKeys[notice.reason], { count: notice.sessionIds.length }) }}
      <template v-if="notice.reason === 'unknown'">{{ t("presentation.unmarkedUnknown") }}</template>
      <template v-if="notice.reason !== 'missing'" #actions>
        <UiButton size="sm" @click="emit('openSources', notice.sessionIds)">{{
          t("presentation.openSources")
        }}</UiButton>
      </template>
    </UiFlash>
    <div v-if="data" ref="controls" class="synthesis-presentation__controls">
      <ReportCopyButton size="sm" :summary-id="summary.id" :revision="data.revision" :disabled="saving" />
      <UiLabel>{{ t("presentation.revision", { revision: data.revision }) }}</UiLabel>
      <UiButton v-if="modified" size="sm" :disabled="saving" @click="reset">{{ t("presentation.reset") }}</UiButton>
    </div>
    <UiDisclosure v-if="state.hidden.length" :title="t('presentation.hidden', { count: state.hidden.length })" open>
      <div class="synthesis-presentation__controls">
        <UiButton v-for="key in state.hidden" :key="key" size="sm" :disabled="saving" @click="change(key, 'restore')">{{
          t("presentation.restore", { title: t(keys[key]) })
        }}</UiButton>
      </div>
    </UiDisclosure>
    <SynthesisBlock
      v-for="section in data ? sections : []"
      :key="section.key"
      data-testid="synthesis-block"
      :data-section="section.key"
      :title="t(keys[section.key])"
      :hint="section.key === 'themes' ? themeHint : undefined"
      :blocks="section.blocks"
      @open-sources="emit('openSources', $event)"
    >
      <template #actions
        ><PhPushPinSimple v-if="section.pinned" :size="16" aria-hidden="true" /><UiActionMenu
          v-if="data && !saving"
          :label="t('presentation.actions')"
          :header="t(keys[section.key])"
          :icon="PhDotsThreeVertical"
          icon-only
          size="sm"
          :items="options(section.key)"
          @select="change(section.key, $event)"
      /></template>
      <template #block-notices="{ block }">
        <p
          v-for="notice in byReason(blockNoticesOf(block))"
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
      <template #block-actions="{ block, ordinal }"
        ><UiLabel v-if="block.edited" tone="attention">{{ t("presentation.edited") }}</UiLabel
        ><UiIconButton
          v-if="data"
          :icon="PhPencilSimple"
          :label="t('presentation.edit', { title: block.title })"
          size="sm"
          :disabled="saving"
          @click="edit(section.key, ordinal)"
      /></template>
    </SynthesisBlock>
    <UiDisclosure
      v-if="history.length"
      :title="t('presentation.history')"
      :icon="PhClockCounterClockwise"
      :count="history.length"
      ><ul class="synthesis-presentation__history">
        <li v-for="item in history" :key="item.revision">
          {{ t("presentation.revision", { revision: item.revision }) }} · {{ formatDate(item.createdAt) }} · Web
        </li>
      </ul>
      <UiFlash v-if="historyError" tone="danger">{{ historyError }}</UiFlash>
      <UiButton
        v-if="historyHasMore"
        size="sm"
        variant="invisible"
        data-testid="presentation-history-more"
        :disabled="historyLoadingMore"
        @click="presentation.loadMoreHistory()"
        >{{ t("presentation.loadOlderRevisions") }}</UiButton
      ></UiDisclosure
    >
    <ReportBlockEditor ref="editor" :displayed-summary-id="summary.id" @open-sources="emit('openSources', $event)" />
  </div>
</template>
<style scoped>
.synthesis-presentation {
  display: grid;
  gap: var(--space-4);
  min-width: 0;
}
.synthesis-presentation__executive {
  font-size: var(--text-lg);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.synthesis-presentation__executive.is-collapsed {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  overflow: hidden;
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
  max-height: 240px;
  overflow: auto;
  padding: var(--space-3);
  list-style: none;
  font-size: var(--text-sm);
  color: var(--fg-muted);
}
</style>
