<script setup lang="ts">
import { computed, useTemplateRef } from "vue";
import {
  PhArchive,
  PhArrowCounterClockwise,
  PhArrowLeft,
  PhArrowSquareOut,
  PhBookOpen,
  PhCaretDown,
  PhCaretRight,
  PhCaretUp,
  PhClockCounterClockwise,
  PhDotsThreeVertical,
  PhFileMagnifyingGlass,
  PhPencilSimple,
  PhPushPinSimple,
  PhPushPinSimpleSlash,
  PhSealCheck,
} from "@phosphor-icons/vue";
import { KNOWLEDGE_CONVENTION_LIMIT, type KnowledgeRecord } from "@work-intelligence/core";
import { formatDate, formatRelative } from "../../utils/format";
import { knowledgeRoute } from "../../utils/knowledge-route";
import { knowledgeChangeGroups, knowledgeStaleNotes, trustCells } from "../../utils/knowledge-trust";
import { knowledgeConventionVisual, knowledgeStatusVisual, knowledgeTrustVisual } from "../../utils/status";
import UiActionMenu from "../ui/UiActionMenu.vue";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import KnowledgeRecordHistory from "./KnowledgeRecordHistory.vue";
import ReaderTools from "./ReaderTools.vue";
import RecordFacts from "./RecordFacts.vue";
import { useSessionBrief } from "../../composables/useSessionBrief";
import { knowledgeFacts } from "../../utils/record-facts";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import StatusLabel from "./StatusLabel.vue";
import { t, type MessageKey } from "../../i18n";

export type KnowledgeAction = "edit" | "toggle-status" | "source" | "confirm" | "stale-source" | "convention";

const props = defineProps<{
  item: KnowledgeRecord;
  conventionFull?: boolean;
  conventionCount?: number;
  /** Where the record stands in the list, from 1; 0 when the list does not hold it. */
  position: number;
  total: number;
  hasPrevious: boolean;
  hasNext: boolean;
  /** Shows the way back to the list, for a screen that holds one column. */
  backable?: boolean;
  /** The place in the side column for the right end of the toolbar. */
  toolsTarget?: HTMLElement | null;
}>();
const emit = defineEmits<{
  action: [action: KnowledgeAction, item: KnowledgeRecord];
  previous: [];
  next: [];
  back: [];
}>();

const conventionReasonKeys = {
  unmarked: "knowledge.conventionReasonUnmarked",
  archived: "knowledge.conventionReasonArchived",
  superseded: "knowledge.conventionReasonSuperseded",
  needs_review: "knowledge.conventionReasonNeedsReview",
  agent_edit: "knowledge.conventionReasonAgentEdit",
  import_cap: "knowledge.conventionReasonImportCap",
  import_changed: "knowledge.conventionReasonImportChanged",
} as const satisfies Record<NonNullable<KnowledgeRecord["conventionWithdrawal"]>["reason"], MessageKey>;
const conventionActorKeys = {
  user: "knowledge.conventionByUser",
  agent: "knowledge.conventionByAgent",
  system: "knowledge.conventionBySystem",
} as const satisfies Record<NonNullable<KnowledgeRecord["conventionWithdrawal"]>["by"], MessageKey>;

const source = useSessionBrief(() => props.item.sessionId ?? "");

const history = useTemplateRef<InstanceType<typeof KnowledgeRecordHistory>>("history");

const stalenessUnchecked = computed(() => Boolean(props.item.stalenessUnchecked && !props.item.possiblyStale));
const staleNotes = computed(() => knowledgeStaleNotes(props.item));
const changeGroups = computed(() => knowledgeChangeGroups(props.item));
const trustBar = computed(() =>
  props.item.evidence ? trustCells(props.item.evidence.confirmed, props.item.evidence.contradicted) : [],
);
const conventionEligible = computed(() => props.item.status === "active" && !props.item.review);
const conventionWithdrawalNote = computed(() => {
  const withdrawal = props.item.conventionWithdrawal;
  if (!withdrawal || props.item.conventionConfirmedAt || withdrawal.reason === "unmarked") return "";
  return t("knowledge.conventionWithdrawn", {
    reason: t(conventionReasonKeys[withdrawal.reason]),
    by: t(conventionActorKeys[withdrawal.by]),
    when: formatRelative(withdrawal.at),
  });
});
const conventionAction = computed(() => {
  if (props.item.conventionConfirmedAt) {
    return { value: "convention" as const, label: t("knowledge.conventionUnset"), icon: PhPushPinSimpleSlash };
  }
  if (!conventionEligible.value) return undefined;
  return {
    value: "convention" as const,
    label: t("knowledge.conventionSet"),
    icon: PhPushPinSimple,
    ...(props.conventionFull
      ? {
          disabled: true,
          description: t("knowledge.conventionLimitHint", {
            count: props.conventionCount ?? KNOWLEDGE_CONVENTION_LIMIT,
            limit: KNOWLEDGE_CONVENTION_LIMIT,
          }),
        }
      : {}),
  };
});
const menuItems = computed(() => [
  ...(conventionAction.value ? [conventionAction.value] : []),
  ...(props.item.possiblyStale
    ? [{ value: "stale-source" as const, label: t("knowledge.viewTheSessionThatChanged"), icon: PhFileMagnifyingGlass }]
    : []),
  { value: "history" as const, label: t("knowledge.changeHistory"), icon: PhClockCounterClockwise },
  ...(props.item.sessionId
    ? [{ value: "source" as const, label: t("knowledge.viewSourceSession"), icon: PhArrowSquareOut }]
    : []),
  props.item.status === "active"
    ? { value: "toggle-status" as const, label: t("common.archive"), icon: PhArchive }
    : { value: "toggle-status" as const, label: t("knowledge.restore"), icon: PhArrowCounterClockwise },
]);
const facts = computed(() => knowledgeFacts(props.item));
const tags = computed(() => [
  ...(props.item.conventionConfirmedAt ? [knowledgeConventionVisual.label] : []),
  ...props.item.tags,
]);
const confirmed = computed(() => props.item.evidence?.confirmed ?? 0);
const contradicted = computed(() => props.item.evidence?.contradicted ?? 0);
const trustSentence = computed(() => {
  if (confirmed.value + contradicted.value === 0) return t("knowledge.trustNone");
  return contradicted.value === 0
    ? t("knowledge.trustUncontradicted", { confirmed: confirmed.value })
    : t("knowledge.trustContradicted", { confirmed: confirmed.value, contradicted: contradicted.value });
});
const sourceTitle = computed(() => {
  if (source.session.value) return source.session.value.title;
  return source.failed.value ? t("knowledge.sourceWorkUnavailable") : t("common.loading");
});

function onMenu(value: KnowledgeAction | "history"): void {
  if (value === "history") void history.value?.reveal("history");
  else emit("action", value, props.item);
}
</script>

<template>
  <article class="knowledge-reader" data-testid="knowledge-reader">
    <div class="knowledge-reader__toolbar" data-reader-bar role="toolbar" :aria-label="t('knowledge.recordActions')">
      <UiIconButton v-if="backable" :icon="PhArrowLeft" :label="t('knowledge.backToList')" @click="emit('back')" />
      <ReaderTools :target="toolsTarget" :label="t('knowledge.recordActions')">
        <span class="knowledge-reader__position">
          <template v-if="position > 0">{{ t("knowledge.recordPosition", { position, total }) }}</template>
        </span>
        <UiIconButton :icon="PhPencilSimple" :label="t('knowledge.edit')" @click="emit('action', 'edit', item)" />
        <UiIconButton :icon="PhSealCheck" :label="t('knowledge.stillValid')" @click="emit('action', 'confirm', item)" />
        <slot name="tools" />
        <UiActionMenu
          icon-only
          :icon="PhDotsThreeVertical"
          icon-weight="bold"
          :label="t('knowledge.more')"
          align="end"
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

    <h2 class="knowledge-reader__title">{{ item.title }}</h2>
    <RecordFacts :facts="facts" placement="under" />
    <p class="knowledge-reader__body">{{ item.body }}</p>

    <UiFlash v-if="item.status === 'archived'">
      {{ t("knowledge.knowledgeIsArchived") }}
      <template #actions
        ><UiButton size="sm" @click="emit('action', 'toggle-status', item)">{{
          t("knowledge.restore")
        }}</UiButton></template
      >
    </UiFlash>
    <div v-else-if="item.status !== 'active'">
      <StatusLabel :status="knowledgeStatusVisual[item.status]" />
    </div>
    <div v-if="item.review || item.possiblyStale" class="knowledge-reader__card">
      <div>
        <StatusLabel v-if="item.review" :status="knowledgeTrustVisual.needsReview" />
        <StatusLabel v-if="item.possiblyStale" :status="knowledgeTrustVisual.possiblyStale" />
      </div>
      <p v-if="item.review" class="knowledge-reader__reason knowledge-reader__reason--danger">
        {{ t("knowledge.aSessionReportedThatThis", { value: formatRelative(item.review.at) }) }}
      </p>
      <p v-else-if="item.possiblyStale" class="knowledge-reader__reason">
        {{
          t("knowledge.changed", {
            sessionTitle: item.possiblyStale.sessionTitle,
            when: formatRelative(item.possiblyStale.completedAt),
          })
        }}
        <code>{{ item.possiblyStale.paths.join(t("common.listSeparator")) }}</code><template
          v-if="item.possiblyStale.sessionCount > 1"
          >{{
            t("knowledge.sessionsChangedThesePathsSince", { sessionCount: item.possiblyStale.sessionCount })
          }}</template
        >{{ t("common.sentenceEnd") }}
      </p>
      <ul v-if="changeGroups.length > 0" class="knowledge-reader__groups">
        <li v-for="group in changeGroups" :key="group">{{ group }}</li>
      </ul>
      <div class="knowledge-reader__card-actions">
        <UiButton variant="primary" size="sm" @click="emit('action', 'confirm', item)">{{
          t("knowledge.stillValid")
        }}</UiButton>
        <UiButton size="sm" @click="emit('action', 'edit', item)">{{ t("knowledge.updateContent") }}</UiButton>
      </div>
    </div>
    <p v-if="stalenessUnchecked" class="knowledge-reader__reason">
      <span data-testid="knowledge-staleness-unchecked">{{ t("knowledge.stalenessUncheckedReason") }}</span>
      <UiButton variant="link" size="sm" @click="emit('action', 'confirm', item)">{{
        t("knowledge.stillValid")
      }}</UiButton>
    </p>
    <p v-if="conventionWithdrawalNote" class="knowledge-reader__reason" data-testid="convention-withdrawn">
      {{ conventionWithdrawalNote }}
      <UiButton
        v-if="conventionEligible && !conventionFull"
        variant="link"
        size="sm"
        @click="emit('action', 'convention', item)"
        >{{ t("knowledge.conventionReconfirm") }}</UiButton
      >
    </p>
    <p v-if="staleNotes.broadAppliesTo" class="knowledge-reader__note">{{ staleNotes.broadAppliesTo }}</p>
    <p v-if="staleNotes.broadChanges" class="knowledge-reader__note">{{ staleNotes.broadChanges }}</p>

    <h3>{{ t("knowledge.trust") }}</h3>
    <span v-if="trustBar.length > 0" class="knowledge-reader__trust-bar" aria-hidden="true"
      ><i v-for="(cell, index) in trustBar" :key="index" :class="`knowledge-reader__cell--${cell}`"></i
    ></span>
    <p>
      <UiButton
        v-if="confirmed + contradicted > 0"
        variant="link"
        class="knowledge-reader__wrap"
        @click="history?.reveal('feedback')"
        >{{ trustSentence }}</UiButton
      >
      <span v-else class="knowledge-reader__muted">{{ trustSentence }}</span>
      <template v-if="item.lastConfirmedAt">
        ·
        <time :datetime="item.lastConfirmedAt" :title="formatDate(item.lastConfirmedAt)">{{
          t("knowledge.confirmedValidAt", { value: formatRelative(item.lastConfirmedAt) })
        }}</time>
      </template>
    </p>

    <template v-if="item.appliesTo.length > 0">
      <h3>{{ t("knowledge.appliesToPaths") }}</h3>
      <p class="knowledge-reader__codes">
        <code v-for="pattern in item.appliesTo" :key="pattern" :title="t('knowledge.appliesToPattern', { pattern })">{{
          pattern
        }}</code>
      </p>
    </template>
    <template v-if="item.sessionId || item.supersedesId">
      <h3>{{ t("knowledge.origin") }}</h3>
      <div class="knowledge-reader__origin">
        <template v-if="item.sessionId">
          <p class="knowledge-reader__node">
            <PhBookOpen :size="16" aria-hidden="true" />
            <span>{{ item.title }}</span>
          </p>
          <button
            type="button"
            class="knowledge-reader__source"
            data-testid="knowledge-source"
            @click="emit('action', 'source', item)"
          >
            <PhClockCounterClockwise :size="16" aria-hidden="true" />
            <span>
              <span class="knowledge-reader__source-title">{{ sourceTitle }}</span>
              <small>{{ t("knowledge.sourceWork") }}</small>
            </span>
            <PhCaretRight :size="16" aria-hidden="true" />
          </button>
        </template>
        <RouterLink v-if="item.supersedesId" :to="knowledgeRoute(item.projectId, item.supersedesId)">{{
          t("knowledge.viewSupersededKnowledge")
        }}</RouterLink>
      </div>
    </template>
    <h3>{{ t("knowledge.tags") }}</h3>
    <p>{{ tags.length > 0 ? tags.join(t("common.listSeparator")) : t("knowledge.noTags") }}</p>

    <UiDisclosure
      v-if="item.references.length > 0"
      class="knowledge-reader__fold"
      :title="t('knowledge.references')"
      :count="item.references.length"
    >
      <p class="knowledge-reader__codes">
        <code v-for="reference in item.references" :key="reference">{{ reference }}</code>
      </p>
    </UiDisclosure>
    <KnowledgeRecordHistory ref="history" :key="item.id" :knowledge-id="item.id" />
  </article>
</template>

<style scoped>
.knowledge-reader {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.knowledge-reader__toolbar {
  position: sticky;
  top: calc(-1 * var(--space-4));
  z-index: 2;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-height: calc(var(--space-8) + 2 * var(--space-2));
  margin: calc(-1 * var(--space-4)) 0 0;
  padding: var(--space-2) 0;
  background: var(--bg-surface);
}

.knowledge-reader__position {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.knowledge-reader__origin {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
}

.knowledge-reader__node {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.knowledge-reader__node svg,
.knowledge-reader__source svg {
  flex: none;
}

/* The elbow that hangs the source work under the record. */
.knowledge-reader__source {
  position: relative;
  display: flex;
  max-width: 100%;
  align-items: center;
  gap: var(--space-3);
  margin-inline-start: var(--space-8);
  padding: var(--space-1) var(--space-2);
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg);
  font: inherit;
  font-size: var(--text-sm);
  text-align: start;
  cursor: pointer;
}

.knowledge-reader__source::before {
  position: absolute;
  top: calc(-1 * var(--space-2));
  bottom: 50%;
  left: calc(-1 * var(--space-4));
  width: var(--space-4);
  border-bottom: 1px solid var(--border);
  border-left: 1px solid var(--border);
  border-bottom-left-radius: var(--radius);
  content: "";
}

.knowledge-reader__source:hover {
  background: var(--bg-muted);
}

.knowledge-reader__source-title {
  display: block;
  overflow-wrap: anywhere;
}

.knowledge-reader__source small {
  color: var(--fg-muted);
}

.knowledge-reader__title {
  font-size: var(--text-2xl);
  font-weight: 600;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.knowledge-reader__card-actions,
.knowledge-reader__codes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
}

.knowledge-reader__card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-4) var(--space-6);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
}

.knowledge-reader__body {
  line-height: 1.8;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.knowledge-reader h3 {
  margin-top: var(--space-4);
  font-size: var(--text-lg);
  font-weight: 600;
}

/* A long sentence or Session title wraps inside its button. */
.knowledge-reader__wrap {
  max-width: 100%;
  white-space: normal;
  text-align: start;
}

.knowledge-reader__muted {
  color: var(--fg-muted);
}

.knowledge-reader__fold {
  border: 0;
}

.knowledge-reader__fold :deep(summary) {
  padding-inline: 0;
  border-bottom: 0;
  background: none;
}

.knowledge-reader__reason {
  color: var(--attention);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.knowledge-reader__reason--danger {
  color: var(--danger);
}

.knowledge-reader__reason code,
.knowledge-reader__codes code {
  overflow-wrap: anywhere;
}

.knowledge-reader__note,
.knowledge-reader__groups {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.knowledge-reader__groups {
  margin: 0;
  padding: 0;
  list-style: none;
}

.knowledge-reader__trust-bar {
  display: inline-flex;
  gap: 2px;
}

.knowledge-reader__trust-bar i {
  width: 6px;
  height: 12px;
  border-radius: var(--radius-xs);
}

.knowledge-reader__cell--confirmed {
  background: var(--success);
}

.knowledge-reader__cell--contradicted {
  background: var(--danger);
}
</style>
