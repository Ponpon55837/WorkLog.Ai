<script setup lang="ts">
import { computed } from "vue";
import { Ban, FileDiff } from "lucide-vue-next";
import type { WorkSessionRecord } from "@work-intelligence/core";
import {
  formatClock,
  formatDate,
  formatReadableSummary,
  formatRelative,
  wasUpdatedAfterFinalize,
} from "../../utils/format";
import { workSummarySectionLabels } from "../../utils/labels";
import { sessionGitSource } from "../../utils/session-git";
import { findSessionMatch, type MatchedField } from "../../utils/session-match";
import { sessionVerificationVisual } from "../../utils/status";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiHighlightedText from "../ui/UiHighlightedText.vue";
import UiLabel from "../ui/UiLabel.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

const props = withDefaults(
  defineProps<{
    session: WorkSessionRecord;
    showSummary?: boolean;
    timeline?: boolean;
    createdKnowledge?: number;
    highlight?: string;
  }>(),
  { showSummary: true, timeline: false, createdKnowledge: 0, highlight: "" },
);
const emit = defineEmits<{ open: [session: WorkSessionRecord] }>();

const verification = computed(() => sessionVerificationVisual(props.session));
const firstOutcome = computed(
  () => props.session.workSummary?.outcomes[0] ?? formatReadableSummary(props.session.summary).split("\n")[0],
);
const match = computed(() =>
  props.highlight.trim() === ""
    ? undefined
    : findSessionMatch(props.session, props.highlight, [
        props.session.title,
        ...(props.showSummary && firstOutcome.value ? [firstOutcome.value] : []),
      ]),
);

function fieldLabel(field: MatchedField): string {
  if (field === "summary") return t("session.summary");
  if (field === "changedFiles") return t("labels.changedFiles");
  return workSummarySectionLabels.find((section) => section.key === field)?.label ?? field;
}
</script>

<template>
  <UiBoxRow
    :class="['session-row', { 'session-row--timeline': timeline }]"
    clickable
    data-testid="session-row"
    @select="emit('open', session)"
  >
    <template #leading>
      <template v-if="timeline">
        <time class="session-row__time" :datetime="session.completedAt">{{ formatClock(session.completedAt) }}</time>
        <span class="session-row__rail" aria-hidden="true"
          ><span :class="['session-row__dot', `session-row__dot--${verification.tone}`]"></span
        ></span>
      </template>
      <component
        :is="verification.icon"
        v-else
        :size="16"
        :stroke-width="1.75"
        :class="`tone-${verification.tone}`"
        :aria-label="`Verification ${verification.label}`"
      />
    </template>
    <template #title><UiHighlightedText :text="session.title" :query="highlight" /></template>
    <template #labels>
      <UiLabel v-if="session.voided" tone="danger" :icon="Ban">{{ t("session.voidedLabel") }}</UiLabel>
      <StatusLabel :status="verification" :show-icon="false" />
    </template>
    <template #meta>
      <span>{{ session.projectName }}</span>
      <template v-if="!timeline">
        ·
        <time :datetime="session.completedAt" :title="formatDate(session.completedAt)">{{
          formatRelative(session.completedAt)
        }}</time>
      </template>
      <template v-if="wasUpdatedAfterFinalize(session)">
        ·
        <time
          :datetime="session.updatedAt"
          :title="t('session.lastUpdatedAt', { value: formatDate(session.updatedAt) })"
          >{{ t("common.updated", { value: formatRelative(session.updatedAt) }) }}</time
        ></template
      >
      <template v-if="session.gitBranch">
        · <span :title="sessionGitSource(session)">{{ session.gitBranch }}</span></template
      >
      <template v-if="timeline && session.agentClient"> · {{ session.agentClient }}</template>
      <template v-if="timeline && createdKnowledge > 0">
        ·
        <span class="session-row__knowledge">{{ t("sessions.newKnowledge", { count: createdKnowledge }) }}</span>
      </template>
      <template v-if="!timeline && showSummary && firstOutcome">
        · <UiHighlightedText :text="firstOutcome" :query="highlight"
      /></template>
    </template>
    <p v-if="timeline && showSummary && firstOutcome" class="session-row__summary" :title="firstOutcome">
      <UiHighlightedText :text="firstOutcome" :query="highlight" />
    </p>
    <p v-if="match" class="session-row__match" data-testid="session-match">
      <template v-if="match.kind === 'excerpt'"
        >{{ t("sessions.matchedField", { field: fieldLabel(match.field) })
        }}<UiHighlightedText :text="match.text" :query="highlight"
      /></template>
      <template v-else>{{ t("sessions.matchedInEvents") }}</template>
    </p>
    <template #trailing>
      <UiLabel class="hide-sm" :icon="FileDiff">{{ session.changedFiles.length }}</UiLabel>
    </template>
  </UiBoxRow>
</template>

<style scoped>
.tone-success {
  color: var(--success);
}
.tone-danger {
  color: var(--danger);
}
.tone-attention {
  color: var(--attention);
}
.tone-neutral {
  color: var(--fg-muted);
}

/* Timeline layout. The rail is stretched over the row padding so the line joins the rows of one day. */
.session-row--timeline :deep(.ui-box-row__leading) {
  align-self: stretch;
  gap: var(--space-2);
  padding-top: 0;
}

.session-row--timeline {
  padding-block: var(--space-2);
}

/* Two lines: the title with its verification, then the first outcome with where the work was done at its right. */
.session-row--timeline :deep(.ui-box-row__main) {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--space-4);
}

.session-row--timeline :deep(.ui-box-row__title) {
  flex: 0 0 100%;
}

.session-row--timeline :deep(.ui-box-row__meta) {
  order: 2;
  flex: 0 1 auto;
  max-width: 45%;
}

.session-row__time {
  flex: 0 0 auto;
  min-width: 3.25rem;
  padding-top: 1px;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.session-row__rail {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  justify-content: center;
  width: 12px;
  margin: calc(-1 * var(--space-2)) 0;
}

.session-row__rail::before {
  content: "";
  position: absolute;
  inset: 0 auto;
  width: 1px;
  background: var(--border);
}

.session-row__dot {
  position: relative;
  box-sizing: border-box;
  align-self: flex-start;
  width: 10px;
  height: 10px;
  margin-top: calc(var(--space-2) + 6px);
  border: 2px solid var(--fg-muted);
  border-radius: var(--radius-pill);
  background: var(--bg-surface);
}

.session-row__dot--success {
  border-color: var(--success);
}
.session-row__dot--danger {
  border-color: var(--danger);
  background: var(--danger);
}
.session-row__dot--attention {
  border-color: var(--attention);
}
.session-row__dot--accent {
  border-color: var(--accent);
}

.session-row__summary {
  order: 1;
  flex: 1 1 0;
  min-width: 0;
  margin-top: 2px;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-row__match {
  order: 3;
  flex: 0 0 100%;
  margin-top: 2px;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-row__knowledge {
  color: var(--accent);
  font-weight: 500;
}

@media (max-width: 639px) {
  .session-row--timeline :deep(.ui-box-row__meta),
  .session-row__summary {
    flex: 0 0 100%;
    max-width: 100%;
  }

  /* A wrapped label would cost every row a line; beside the title it costs none. */
  .session-row :deep(.ui-box-row__title) {
    flex-wrap: nowrap;
    align-items: flex-start;
    justify-content: space-between;
  }

  .session-row :deep(.ui-box-row__title > .ui-label) {
    flex-shrink: 0;
  }

  .session-row__match {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .session-row__time {
    min-width: 2.75rem;
    font-size: var(--text-xs);
  }
}
</style>
