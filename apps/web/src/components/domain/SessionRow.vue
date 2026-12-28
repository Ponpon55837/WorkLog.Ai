<script setup lang="ts">
import { computed } from "vue";
import { PhProhibit, PhGitDiff } from "@phosphor-icons/vue";
import type { WorkSessionRecord } from "@work-intelligence/core";
import {
  firstSentence,
  formatClock,
  formatDate,
  formatReadableSummary,
  formatRelative,
  wasUpdatedAfterFinalize,
  formatDuration,
  formatDayTime,
} from "../../utils/format";
import { changedPaths } from "../../utils/changed-files";
import { workSummarySectionLabels } from "../../utils/labels";
import { sessionGitSource } from "../../utils/session-git";
import { findSessionMatch, type MatchedField } from "../../utils/session-match";
import { sessionVerificationVisual } from "../../utils/status";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiHighlightedText from "../ui/UiHighlightedText.vue";
import UiLabel from "../ui/UiLabel.vue";
import StatusLabel from "./StatusLabel.vue";
import { agentClientName } from "../../utils/agent-reads";
import { t } from "../../i18n";

const props = withDefaults(
  defineProps<{
    session: WorkSessionRecord;
    showSummary?: boolean;
    timeline?: boolean;
    highlight?: string;
    selected?: boolean;
    /**
     * A report chapter's row: the time stands at the right and the result is told by the icon alone, under a heading or
     * beside it. "work" adds what came out of it, "agent" who did it.
     */
    aside?: "work" | "agent";
  }>(),
  { showSummary: true, timeline: false, highlight: "" },
);
const emit = defineEmits<{ open: [session: WorkSessionRecord] }>();

const verification = computed(() => sessionVerificationVisual(props.session));
// The list shows what the record says of itself; a row outside it leads with what was done.
const firstOutcome = computed(() => {
  const summary = formatReadableSummary(props.session.summary).split("\n")[0];
  const outcome = props.session.workSummary?.outcomes[0];
  return props.timeline ? summary || outcome : (outcome ?? summary);
});
const lead = computed(() => firstSentence(firstOutcome.value ?? ""));
/** What was done, as a report's work row says it. */
const done = computed(() => props.session.workSummary?.outcomes.join(t("session.comma")) || firstOutcome.value);
/** Empty without a start, and for an old record whose start is after its completion. */
const took = computed(() => {
  const { startedAt, completedAt } = props.session;
  return startedAt ? formatDuration(startedAt, completedAt) : "";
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
    <template #title
      ><span class="session-row__title" :title="session.title"
        ><UiHighlightedText :text="session.title" :query="highlight" /></span
    ></template>
    <template #meta>
      <span v-if="aside === 'work'" :title="done">{{ done }}</span>
      <!-- The history list says it in one line: the project, then the first sentence of what was done. -->
      <span v-else-if="timeline" :title="lead"
        >{{ session.projectName
        }}<template v-if="lead">{{ " · " }}<UiHighlightedText :text="lead" :query="highlight" /></template
      ></span>
      <span v-else>{{ session.projectName }}</span>
      <template v-if="timeline" />
      <template v-else-if="aside">
        <template v-if="aside === 'agent' && session.agentClient">
          · {{ agentClientName(session.agentClient) }}</template
        >
        <template v-if="aside === 'agent' && took"> · {{ took }}</template>
        <template v-if="aside === 'agent'">
          · {{ t("common.files", { value: changedPaths(session).length }) }}</template
        >
      </template>
      <template v-else>
        ·
        <time :datetime="session.completedAt" :title="formatDate(session.completedAt)">{{
          formatRelative(session.completedAt)
        }}</time>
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
        <template v-if="showSummary && firstOutcome">
          · <span :title="firstOutcome"><UiHighlightedText :text="firstOutcome" :query="highlight" /></span
        ></template>
      </template>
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
      <time
        v-if="timeline"
        class="session-row__when"
        :datetime="session.completedAt"
        :title="formatDate(session.completedAt)"
        >{{ formatClock(session.completedAt) }}</time
      >
      <UiLabel v-else-if="!aside" class="hide-sm" :icon="PhGitDiff">{{ changedPaths(session).length }}</UiLabel>
    </template>
  </UiBoxRow>
</template>

<style scoped>
/* In the history list a title keeps to one line, as in the design; hover has the whole of it. */
.session-row--timeline :deep(.ui-box-row__link) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-row--timeline :deep(.ui-box-row__meta) {
  line-height: 1.5;
}

.session-row--timeline .session-row__title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tone-success {
  color: var(--success);
}
/* In the history list a pass is the ordinary case, so its tick takes the text colour. */
.session-row--timeline .tone-success {
  color: var(--fg);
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

/* A fixed width keeps every title on one left edge, whatever the icon's own width. */
.session-row__verification {
  display: inline-flex;
  flex: none;
  justify-content: center;
  width: 18px;
}

.session-row__when {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.session-row__match {
  margin-top: 2px;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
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
