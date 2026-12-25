<script setup lang="ts">
import { computed, ref, useId } from "vue";
import {
  PhArchive,
  PhArrowCounterClockwise,
  PhPushPinSimple,
  PhPushPinSimpleSlash,
  PhSealCheck,
  PhArrowSquareOut,
  PhFileMagnifyingGlass,
  PhClockCounterClockwise,
  PhPencilSimple,
} from "@phosphor-icons/vue";
import { KNOWLEDGE_CONVENTION_LIMIT, type KnowledgeRecord } from "@work-intelligence/core";
import { formatDate, formatRelative } from "../../utils/format";
import { knowledgeChangeGroups, knowledgeStaleNotes, trustCells } from "../../utils/knowledge-trust";
import {
  knowledgeConventionVisual,
  knowledgeKindVisual,
  knowledgeStatusVisual,
  knowledgeTrustVisual,
} from "../../utils/status";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiButton from "../ui/UiButton.vue";
import StatusLabel from "./StatusLabel.vue";
import { t, type MessageKey } from "../../i18n";

export type KnowledgeAction =
  "edit" | "history" | "toggle-status" | "source" | "confirm" | "stale-source" | "convention";

const props = defineProps<{ item: KnowledgeRecord; conventionFull?: boolean; conventionCount?: number }>();
const emit = defineEmits<{ action: [action: KnowledgeAction, item: KnowledgeRecord] }>();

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

const detailsId = useId();

const expanded = ref(false);

const stalenessUnchecked = computed(() => Boolean(props.item.stalenessUnchecked && !props.item.possiblyStale));
const staleNotes = computed(() => knowledgeStaleNotes(props.item));
const changeGroups = computed(() => knowledgeChangeGroups(props.item));
const hasChips = computed(
  () => props.item.tags.length > 0 || props.item.references.length > 0 || props.item.appliesTo.length > 0,
);
const kind = computed(() => knowledgeKindVisual[props.item.kind]);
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
const actions = computed(() => [
  { value: "edit" as const, label: t("knowledge.edit"), icon: PhPencilSimple },
  { value: "confirm" as const, label: t("knowledge.stillValid"), icon: PhSealCheck },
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
</script>

<template>
  <UiBoxRow tag="article" class="knowledge-row" data-testid="knowledge-row">
    <template #leading>
      <component :is="kind.icon" :size="18" :class="`tone-${kind.tone}`" aria-hidden="true" />
    </template>
    <template #title>{{ item.title }}</template>
    <template #labels>
      <StatusLabel :status="kind" :show-icon="false" />
      <StatusLabel v-if="item.conventionConfirmedAt" :status="knowledgeConventionVisual" />
      <StatusLabel v-if="item.status !== 'active'" :status="knowledgeStatusVisual[item.status]" />
      <StatusLabel v-if="item.review" :status="knowledgeTrustVisual.needsReview" />
      <StatusLabel v-if="item.possiblyStale" :status="knowledgeTrustVisual.possiblyStale" />
      <StatusLabel v-else-if="stalenessUnchecked" :status="knowledgeTrustVisual.stalenessUnchecked" />
    </template>
    <p v-if="item.review" class="knowledge-row__reason knowledge-row__reason--danger">
      {{
        t("knowledge.aSessionReportedThatThis", {
          value: formatRelative(item.review.at),
        })
      }}
    </p>
    <p v-else-if="item.possiblyStale" class="knowledge-row__reason">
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
    <p v-if="stalenessUnchecked" class="knowledge-row__reason" data-testid="knowledge-staleness-unchecked">
      {{ t("knowledge.stalenessUncheckedReason") }}
    </p>
    <p v-if="conventionWithdrawalNote" class="knowledge-row__reason" data-testid="convention-withdrawn">
      {{ conventionWithdrawalNote }}
      <UiButton
        v-if="conventionEligible && !conventionFull"
        variant="link"
        size="sm"
        @click="emit('action', 'convention', item)"
        >{{ t("knowledge.conventionReconfirm") }}</UiButton
      >
    </p>
    <p v-if="staleNotes.broadAppliesTo" class="knowledge-row__note">{{ staleNotes.broadAppliesTo }}</p>
    <p v-if="staleNotes.broadChanges" class="knowledge-row__note">{{ staleNotes.broadChanges }}</p>
    <div :id="detailsId" class="knowledge-row__details">
      <p :class="['knowledge-row__body', { 'is-expanded': expanded }]">{{ item.body }}</p>
      <ul v-if="expanded && changeGroups.length > 0" class="knowledge-row__groups">
        <li v-for="group in changeGroups" :key="group">{{ group }}</li>
      </ul>
      <div v-if="expanded && hasChips" class="knowledge-row__chips">
        <span v-for="tag in item.tags" :key="`tag-${tag}`" class="knowledge-row__tag">#{{ tag }}</span>
        <code v-for="reference in item.references" :key="`ref-${reference}`" class="knowledge-row__ref">{{
          reference
        }}</code>
        <code
          v-for="pattern in item.appliesTo"
          :key="`applies-${pattern}`"
          class="knowledge-row__ref"
          :title="t('knowledge.appliesToPattern', { pattern })"
          >{{ t("knowledge.appliesTo", { pattern }) }}</code
        >
      </div>
    </div>
    <div class="knowledge-row__meta">
      <span v-if="item.projectName">{{ item.projectName }} · </span>
      <time :datetime="item.updatedAt" :title="formatDate(item.updatedAt)">{{
        t("common.updated", { value: formatRelative(item.updatedAt) })
      }}</time>
      <template v-if="item.evidence">
        ·
        <span v-if="trustBar.length > 0" class="knowledge-row__trust-bar" aria-hidden="true"
          ><i v-for="(cell, index) in trustBar" :key="index" :class="`knowledge-row__cell--${cell}`"></i
        ></span>
        <UiButton
          variant="link"
          :aria-label="
            t('knowledge.confirmedTimesContradictedTimesView', {
              confirmed: item.evidence.confirmed,
              contradicted: item.evidence.contradicted,
            })
          "
          @click="emit('action', 'history', item)"
        >
          {{
            t("knowledge.confirmedContradicted", {
              confirmed: item.evidence.confirmed,
              contradicted: item.evidence.contradicted,
            })
          }}
        </UiButton>
      </template>
      <template v-if="item.lastConfirmedAt">
        ·
        <time :datetime="item.lastConfirmedAt" :title="formatDate(item.lastConfirmedAt)">{{
          t("knowledge.confirmedValidAt", { value: formatRelative(item.lastConfirmedAt) })
        }}</time>
      </template>
      <UiButton
        variant="link"
        size="sm"
        class="knowledge-row__more"
        :aria-expanded="expanded"
        :aria-controls="detailsId"
        @click="expanded = !expanded"
      >
        {{ expanded ? t("knowledge.collapse") : t("knowledge.showDetails") }}
      </UiButton>
    </div>
    <template #trailing>
      <UiActionMenu
        :label="t('knowledge.more')"
        hide-label-on-mobile
        variant="button"
        size="sm"
        align="end"
        :items="actions"
        @select="emit('action', $event, item)"
      />
    </template>
  </UiBoxRow>
</template>

<style scoped>
/* DOM order is the reading order: title, why it may be stale, body, trust and source line, then the quiet tag line. */
.knowledge-row__meta {
  margin-top: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* Elements carrying a tooltip (e.g. <time title>) sit above the stretched link so hover still works. */
.knowledge-row__meta :deep([title]) {
  position: relative;
  z-index: 1;
}

.knowledge-row__reason {
  margin-top: var(--space-1);
  color: var(--attention);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.knowledge-row__note {
  margin-top: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.knowledge-row__reason--danger {
  color: var(--danger);
}

.knowledge-row__reason code {
  overflow-wrap: anywhere;
}

.knowledge-row__body {
  display: -webkit-box;
  margin-top: var(--space-1);
  overflow: hidden;
  color: var(--fg);
  font-size: var(--text-sm);
  line-height: 1.6;
  white-space: pre-line;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
}

.knowledge-row__body.is-expanded {
  display: block;
}

.knowledge-row__more {
  margin-inline-start: var(--space-2);
}

.knowledge-row__trust-bar {
  display: inline-flex;
  gap: 2px;
  margin-right: var(--space-1);
  vertical-align: middle;
}

.knowledge-row__trust-bar i {
  width: 6px;
  height: 12px;
  border-radius: var(--radius-xs);
}

.knowledge-row__cell--confirmed {
  background: var(--success);
}

.knowledge-row__cell--contradicted {
  background: var(--danger);
}

.knowledge-row__groups {
  margin-top: var(--space-1);
  padding: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  line-height: 1.6;
  list-style: none;
}

.knowledge-row__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0 var(--space-3);
  margin-top: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.knowledge-row__ref {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.tone-accent {
  color: var(--accent);
}
.tone-done {
  color: var(--done);
}
.tone-attention {
  color: var(--attention);
}
.tone-success {
  color: var(--success);
}
.tone-neutral {
  color: var(--fg-muted);
}
</style>
