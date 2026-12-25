<script setup lang="ts">
import { computed } from "vue";
import { PhProhibit, PhGitDiff } from "@phosphor-icons/vue";
import type { WorkSessionRecord } from "@work-intelligence/core";
import {
  formatClock,
  formatDate,
  formatReadableSummary,
  formatRelative,
  wasUpdatedAfterFinalize,
  formatDuration,
  formatDayTime,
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
    selected?: boolean;
    /**
     * A report chapter's row: the time stands at the right and the result is told by the icon alone, under a heading or
     * beside it. "work" adds what came out of it, "agent" who did it.
     */
    aside?: "work" | "agent";
  }>(),
  { showSummary: true, timeline: false, createdKnowledge: 0, highlight: "" },
);
const emit = defineEmits<{ open: [session: WorkSessionRecord] }>();

const verification = computed(() => sessionVerificationVisual(props.session));
const firstOutcome = computed(
  () => props.session.workSummary?.outcomes[0] ?? formatReadableSummary(props.session.summary).split("\n")[0],
);
/** What was done, as a report's work row says it. */
const done = computed(() => props.session.workSummary?.outcomes.join(t("session.comma")) || firstOutcome.value);
/** How long the work took, only when its start is known. */
const took = computed(() => {
  const { startedAt, completedAt } = props.session;
  return startedAt && startedAt < completedAt ? formatDuration(startedAt, completedAt) : "";
});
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
    :class="{ 'session-row--timeline': timeline, 'session-row--aside': aside }"
    clickable
    :selected="selected"
    :data-session-id="session.id"
    data-testid="session-row"
    @select="emit('open', session)"
  >
    <template #leading>
      <span
        class="session-row__verification"
        role="img"
        :title="`Verification ${verification.label}`"
        :aria-label="`Verification ${verification.label}`"
      >
        <component :is="verification.icon" :size="18" :class="`tone-${verification.tone}`" aria-hidden="true" />
      </span>
    </template>
    <template #title><UiHighlightedText :text="session.title" :query="highlight" /></template>
    <template #meta>
      <span v-if="aside === 'work'" :title="done">{{ done }}</span>
      <span v-else>{{ session.projectName }}</span>
      <template v-if="aside === 'agent'">
        <template v-if="session.agentClient"> · {{ session.agentClient }}</template>
        <template v-if="took"> · {{ took }}</template>
        · {{ t("common.files", { value: session.changedFiles.length }) }}
      </template>
      <template v-if="!timeline && !aside">
        ·
        <time :datetime="session.completedAt" :title="formatDate(session.completedAt)">{{
          formatRelative(session.completedAt)
        }}</time>
      </template>
      <template v-if="!aside && wasUpdatedAfterFinalize(session)">
        ·
        <time
          :datetime="session.updatedAt"
          :title="t('session.lastUpdatedAt', { value: formatDate(session.updatedAt) })"
          >{{ t("common.updated", { value: formatRelative(session.updatedAt) }) }}</time
        ></template
      >
      <template v-if="!aside && session.gitBranch">
        · <span :title="sessionGitSource(session)">{{ session.gitBranch }}</span></template
      >
      <template v-if="timeline && createdKnowledge > 0">
        ·
        <span class="session-row__knowledge">{{ t("sessions.newKnowledge", { count: createdKnowledge }) }}</span>
      </template>
      <template v-if="!aside && showSummary && firstOutcome">
        · <span :title="firstOutcome"><UiHighlightedText :text="firstOutcome" :query="highlight" /></span
      ></template>
      <template v-if="timeline && session.agentClient"> · {{ session.agentClient }}</template>
    </template>
    <p v-if="match" class="session-row__match" data-testid="session-match">
      <template v-if="match.kind === 'excerpt'"
        >{{ t("sessions.matchedField", { field: fieldLabel(match.field) })
        }}<UiHighlightedText :text="match.text" :query="highlight"
      /></template>
      <template v-else>{{ t("sessions.matchedInEvents") }}</template>
    </p>
    <template #trailing>
      <UiLabel v-if="session.voided" tone="danger" :icon="PhProhibit">{{ t("session.voidedLabel") }}</UiLabel>
      <time
        v-if="aside"
        class="session-row__when"
        :datetime="session.completedAt"
        :title="formatDate(session.completedAt)"
        >{{ formatDayTime(session.completedAt) }}</time
      >
      <StatusLabel v-if="!timeline && !aside" :status="verification" :show-icon="false" />
      <span v-if="timeline" class="session-row__when">
        <time :datetime="session.completedAt" :title="formatDate(session.completedAt)">{{
          formatClock(session.completedAt)
        }}</time>
        <span class="session-row__files" :title="t('common.files', { value: session.changedFiles.length })">
          <PhGitDiff :size="14" aria-hidden="true" />{{ session.changedFiles.length }}
        </span>
      </span>
      <UiLabel v-else-if="!aside" class="hide-sm" :icon="PhGitDiff">{{ session.changedFiles.length }}</UiLabel>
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

/* In a report a pass is the ordinary case, so its mark is plain text. */
.session-row--aside .tone-success {
  color: var(--fg);
}

/* One width for every result's icon, so the titles of a list start on one edge. */
.session-row__verification {
  display: inline-flex;
  justify-content: center;
  width: 18px;
}

.session-row__when {
  display: grid;
  justify-items: end;
  gap: 2px;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.session-row__files {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.session-row__match {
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
  .session-row__match {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
</style>
