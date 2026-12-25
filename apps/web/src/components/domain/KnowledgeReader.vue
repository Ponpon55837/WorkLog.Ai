<script setup lang="ts">
import { computed, useTemplateRef } from "vue";
import {
  PhArchive,
  PhArrowCounterClockwise,
  PhArrowLeft,
  PhArrowSquareOut,
  PhCaretDown,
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
import {
  knowledgeConventionVisual,
  knowledgeKindVisual,
  knowledgeStatusVisual,
  knowledgeTrustVisual,
} from "../../utils/status";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import KnowledgeRecordHistory from "./KnowledgeRecordHistory.vue";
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

function reveal(section: "feedback" | "history"): void {
  void history.value?.reveal(section);
}

function onMenu(value: KnowledgeAction | "history"): void {
  if (value === "history") reveal("history");
  else emit("action", value, props.item);
}
</script>

<template>
  <article class="knowledge-reader" data-testid="knowledge-reader">
    <div class="knowledge-reader__toolbar" role="toolbar" :aria-label="t('knowledge.recordActions')">
      <UiIconButton v-if="backable" :icon="PhArrowLeft" :label="t('knowledge.backToList')" @click="emit('back')" />
      <span class="knowledge-reader__position">
        <template v-if="position > 0">{{ t("knowledge.recordPosition", { position, total }) }}</template>
      </span>
      <UiIconButton :icon="PhPencilSimple" :label="t('knowledge.edit')" @click="emit('action', 'edit', item)" />
      <UiIconButton :icon="PhSealCheck" :label="t('knowledge.stillValid')" @click="emit('action', 'confirm', item)" />
      <UiActionMenu
        icon-only
        :icon="PhDotsThreeVertical"
        icon-weight="bold"
        :label="t('knowledge.more')"
        variant="button"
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
      <UiIconButton :icon="PhCaretDown" :label="t('knowledge.nextRecord')" :disabled="!hasNext" @click="emit('next')" />
    </div>

    <h2 class="knowledge-reader__title">{{ item.title }}</h2>
    <div class="knowledge-reader__labels">
      <StatusLabel :status="knowledgeKindVisual[item.kind]" />
      <StatusLabel v-if="item.conventionConfirmedAt" :status="knowledgeConventionVisual" />
      <StatusLabel v-if="item.status !== 'active'" :status="knowledgeStatusVisual[item.status]" />
      <StatusLabel v-if="item.review" :status="knowledgeTrustVisual.needsReview" />
      <StatusLabel v-if="item.possiblyStale" :status="knowledgeTrustVisual.possiblyStale" />
      <StatusLabel v-else-if="stalenessUnchecked" :status="knowledgeTrustVisual.stalenessUnchecked" />
    </div>
    <UiFlash v-if="item.status === 'archived'">{{ t("knowledge.knowledgeIsArchived") }}</UiFlash>

    <div v-if="item.review || item.possiblyStale" class="knowledge-reader__card">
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
    <p v-if="stalenessUnchecked" class="knowledge-reader__reason" data-testid="knowledge-staleness-unchecked">
      {{ t("knowledge.stalenessUncheckedReason") }}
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

    <p class="knowledge-reader__body">{{ item.body }}</p>

    <template v-if="item.evidence">
      <h3>{{ t("knowledge.trust") }}</h3>
      <span v-if="trustBar.length > 0" class="knowledge-reader__trust-bar" aria-hidden="true"
        ><i v-for="(cell, index) in trustBar" :key="index" :class="`knowledge-reader__cell--${cell}`"></i
      ></span>
      <p>
        <UiButton
          variant="link"
          :aria-label="
            t('knowledge.confirmedTimesContradictedTimesView', {
              confirmed: item.evidence.confirmed,
              contradicted: item.evidence.contradicted,
            })
          "
          @click="reveal('feedback')"
          >{{
            t("knowledge.confirmedContradicted", {
              confirmed: item.evidence.confirmed,
              contradicted: item.evidence.contradicted,
            })
          }}</UiButton
        >
        <template v-if="item.lastConfirmedAt">
          ·
          <time :datetime="item.lastConfirmedAt" :title="formatDate(item.lastConfirmedAt)">{{
            t("knowledge.confirmedValidAt", { value: formatRelative(item.lastConfirmedAt) })
          }}</time>
        </template>
      </p>
    </template>

    <template v-if="item.appliesTo.length > 0">
      <h3>{{ t("knowledge.appliesToPaths") }}</h3>
      <p class="knowledge-reader__codes">
        <code v-for="pattern in item.appliesTo" :key="pattern" :title="t('knowledge.appliesToPattern', { pattern })">{{
          pattern
        }}</code>
      </p>
    </template>
    <template v-if="item.references.length > 0">
      <h3>{{ t("knowledge.references") }}</h3>
      <p class="knowledge-reader__codes">
        <code v-for="reference in item.references" :key="reference">{{ reference }}</code>
      </p>
    </template>
    <template v-if="item.sessionId || item.supersedesId">
      <h3>{{ t("knowledge.origin") }}</h3>
      <p class="knowledge-reader__origin">
        <UiButton
          v-if="item.sessionId"
          variant="link"
          :icon="PhArrowSquareOut"
          @click="emit('action', 'source', item)"
          >{{ t("knowledge.viewSourceSession") }}</UiButton
        >
        <RouterLink v-if="item.supersedesId" :to="knowledgeRoute(item.projectId, item.supersedesId)">{{
          t("knowledge.viewSupersededKnowledge")
        }}</RouterLink>
      </p>
    </template>
    <template v-if="item.tags.length > 0">
      <h3>{{ t("knowledge.tags") }}</h3>
      <p class="knowledge-reader__codes">
        <span v-for="tag in item.tags" :key="tag">#{{ tag }}</span>
      </p>
    </template>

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
  justify-content: flex-end;
  gap: var(--space-1);
  margin: calc(-1 * var(--space-4)) 0 0;
  padding: var(--space-2) 0;
  background: var(--bg-surface);
}

.knowledge-reader__position {
  margin-inline-end: auto;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.knowledge-reader__title {
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.knowledge-reader__labels,
.knowledge-reader__card-actions,
.knowledge-reader__origin,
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
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.knowledge-reader__body {
  line-height: 1.8;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.knowledge-reader h3 {
  margin-top: var(--space-3);
  font-size: var(--text-md);
  font-weight: 600;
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
