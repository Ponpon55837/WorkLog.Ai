<script setup lang="ts">
import { computed, useTemplateRef } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import {
  PhArchive,
  PhArrowCounterClockwise,
  PhArrowSquareOut,
  PhBookOpen,
  PhClockCounterClockwise,
  PhDotsThreeVertical,
  PhFileMagnifyingGlass,
  PhPencilSimple,
  PhPushPinSimple,
  PhPushPinSimpleSlash,
  PhSealCheck,
  PhWarning,
} from "@phosphor-icons/vue";
import { KNOWLEDGE_CONVENTION_LIMIT, type KnowledgeRecord } from "@work-intelligence/core";
import { listPosition } from "../../utils/list-position";
import { formatRelative } from "../../utils/format";
import { knowledgeRoute } from "../../utils/knowledge-route";
import { broadAppliesToNote, laterChangeNotes, sourceStateNote, trustCells } from "../../utils/knowledge-trust";
import { knowledgeConventionVisual, knowledgeStatusVisual, knowledgeTrustVisual } from "../../utils/status";
import UiActionMenu from "../ui/UiActionMenu.vue";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import ReaderBackButton from "../layout/ReaderBackButton.vue";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import KnowledgeFork from "./KnowledgeFork.vue";
import KnowledgeForkNotice from "./KnowledgeForkNotice.vue";
import KnowledgeRecordHistory from "./KnowledgeRecordHistory.vue";
import PendingNotice from "./PendingNotice.vue";
import ReaderTools from "./ReaderTools.vue";
import RecordFacts from "./RecordFacts.vue";
import RelationTree from "./RelationTree.vue";
import { useKnowledgeActions } from "../../composables/useKnowledge";
import { useSessionBrief } from "../../composables/useSessionBrief";
import { useSessionRelations, type RelationNode } from "../../composables/useSessionRelations";
import { useKnowledgeStore } from "../../stores/knowledge";
import { ownEntry } from "../../utils/own-entry";
import { knowledgeFacts } from "../../utils/record-facts";
import { unreadableNote } from "../../utils/unreadable";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import StatusLabel from "./StatusLabel.vue";
import UiStepButtons from "../ui/UiStepButtons.vue";
import { t, type MessageKey } from "../../i18n";

export type KnowledgeAction = "edit" | "toggle-status" | "source" | "confirm" | "stale-source" | "convention";

const props = defineProps<{
  item: KnowledgeRecord;
  conventionFull?: boolean;
  conventionCount?: number;
  /** Where the record stands in the list, from 1; 0 when the list does not hold it. */
  position: number;
  total: number | undefined;
  hasPrevious: boolean;
  hasNext: boolean;
  /** Its own read will not come, so nothing waits for it. */
  unread?: boolean;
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

const route = useRoute();
const { knowledgeFeedback, openedKnowledge, openedKnowledgePending, knowledgeHistoryError } =
  storeToRefs(useKnowledgeStore());
const { isConfirming } = useKnowledgeActions();
const source = useSessionBrief(() => props.item.sessionId ?? "");
const sourceRelations = useSessionRelations(() => source.detail.value);

const history = useTemplateRef<InstanceType<typeof KnowledgeRecordHistory>>("history");

/** The record as its own read answered it: only that read counts how much later work changed what it covers. */
const opened = computed(() => (openedKnowledge.value?.id === props.item.id ? openedKnowledge.value : undefined));
/** Its own read may still add lines above the actions and the folds. */
const reading = computed(() => !opened.value && !knowledgeHistoryError.value && !props.unread);
const doubted = computed(() => Boolean(props.item.review || props.item.possiblyStale));
const laterChanges = computed(() => (opened.value ? laterChangeNotes(opened.value) : []));
const breadthNote = computed(() => broadAppliesToNote(props.item));
const unreadable = computed(() => unreadableNote(props.item.unreadable));
const sourceNote = computed(() => sourceStateNote(props.item));
const trustBar = computed(() =>
  props.item.evidence ? trustCells(props.item.evidence.confirmed, props.item.evidence.contradicted) : [],
);
const conventionEligible = computed(() => props.item.status === "active" && !props.item.review);
const conventionWithdrawalNote = computed(() => {
  const withdrawal = props.item.conventionWithdrawal;
  if (!withdrawal || props.item.conventionConfirmedAt || withdrawal.reason === "unmarked") return "";
  return t("knowledge.conventionWithdrawn", {
    reason: t(ownEntry<MessageKey>(conventionReasonKeys, withdrawal.reason, "common.unknown")),
    by: t(ownEntry<MessageKey>(conventionActorKeys, withdrawal.by, "common.unknown")),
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
/** Whether some of the confirmations were given by hand; unknown until who reported has been read. */
const byHand = computed(
  () => !opened.value || knowledgeFeedback.value.some((entry) => entry.kind === "manual_confirm" && !entry.reversedAt),
);
const trustSentence = computed(() => {
  if (confirmed.value + contradicted.value === 0) return t("knowledge.trustNone");
  const counts = { confirmed: confirmed.value, contradicted: contradicted.value };
  if (contradicted.value > 0) {
    return t(byHand.value ? "knowledge.trustContradicted" : "knowledge.trustContradictedByWork", counts);
  }
  return t(byHand.value ? "knowledge.trustUncontradicted" : "knowledge.trustUncontradictedByWork", counts);
});
const confirmedAt = computed(() =>
  props.item.lastConfirmedAt
    ? t("knowledge.confirmedValidAt", { value: formatRelative(props.item.lastConfirmedAt) })
    : undefined,
);
const sourceTitle = computed(() => {
  if (source.session.value) return source.session.value.title;
  return source.failed.value ? t("knowledge.sourceWorkUnavailable") : t("common.loading");
});

const origin = computed<RelationNode[]>(() =>
  props.item.sessionId
    ? [
        {
          key: props.item.sessionId,
          icon: PhClockCounterClockwise,
          title: sourceTitle.value,
          relation: t("knowledge.sourceWork"),
          to: { query: { ...route.query, session: props.item.sessionId } },
          testid: "knowledge-source",
          nodes: sourceRelations.value.filter((node) => node.key !== props.item.id),
        },
      ]
    : [],
);

function onMenu(value: KnowledgeAction | "history"): void {
  if (value === "history") void history.value?.reveal();
  else emit("action", value, props.item);
}
</script>

<template>
  <article class="knowledge-reader" data-testid="knowledge-reader" :data-subject="item.id">
    <div class="knowledge-reader__toolbar" data-reader-bar role="toolbar" :aria-label="t('knowledge.recordActions')">
      <ReaderBackButton v-if="backable" :label="t('knowledge.backToList')" @click="emit('back')" />
      <ReaderTools>
        <span class="reader-position">
          <template v-if="position > 0">{{ listPosition(position, total) }}</template>
        </span>
        <UiIconButton :icon="PhPencilSimple" :label="t('knowledge.edit')" @click="emit('action', 'edit', item)" />
        <UiIconButton
          :icon="PhSealCheck"
          :label="t('knowledge.stillValid')"
          :loading="isConfirming(item.id)"
          @click="emit('action', 'confirm', item)"
        />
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

    <h2 class="reader-title">{{ item.title }}</h2>
    <p class="reader-lead knowledge-reader__body">{{ item.body }}</p>

    <UiFlash v-if="item.status === 'archived'" class="knowledge-reader__flash">
      {{ t("knowledge.knowledgeIsArchived") }}
      <template #actions
        ><UiButton size="sm" @click="emit('action', 'toggle-status', item)">{{
          t("knowledge.restore")
        }}</UiButton></template
      >
    </UiFlash>
    <div v-else-if="item.status !== 'active'" class="knowledge-reader__status">
      <StatusLabel :status="knowledgeStatusVisual[item.status]" />
    </div>
    <KnowledgeFork
      v-if="item.status === 'archived'"
      class="knowledge-reader__fork"
      :project-id="item.projectId"
      :knowledge-id="item.id"
      only-open
    />
    <KnowledgeForkNotice v-else-if="item.forkedWith" :project-id="item.projectId" :mark="item.forkedWith" />
    <div v-if="doubted" class="knowledge-reader__card">
      <div>
        <StatusLabel v-if="item.review" :status="knowledgeTrustVisual.needsReview" />
        <StatusLabel v-if="item.possiblyStale" :status="knowledgeTrustVisual.possiblyStale" />
      </div>
      <p v-if="item.review" class="knowledge-reader__reason">
        {{
          t(
            item.review.reason === "source_voided"
              ? "knowledge.sourceSessionVoided"
              : "knowledge.aSessionReportedThatThis",
            { value: formatRelative(item.review.at) },
          )
        }}
      </p>
      <p v-else-if="item.possiblyStale" class="knowledge-reader__reason">
        {{
          t("knowledge.changed", {
            sessionTitle: item.possiblyStale.sessionTitle,
            when: formatRelative(item.possiblyStale.completedAt),
          })
        }}
        <code>{{ item.possiblyStale.paths.join(t("common.listSeparator")) }}</code>{{ t("common.sentenceEnd") }}
      </p>
      <ul v-if="laterChanges.length > 0" class="knowledge-reader__groups" data-testid="knowledge-later-changes">
        <li v-for="note in laterChanges" :key="note">{{ note }}</li>
      </ul>
      <div class="knowledge-reader__card-actions" :data-held="reading">
        <UiButton
          variant="primary"
          size="sm"
          :loading="isConfirming(item.id)"
          @click="emit('action', 'confirm', item)"
          >{{ t("knowledge.stillValid") }}</UiButton
        >
        <UiButton size="sm" @click="emit('action', 'edit', item)">{{ t("knowledge.updateContent") }}</UiButton>
      </div>
    </div>
    <PendingNotice
      v-if="opened && openedKnowledgePending"
      class="knowledge-reader__flash"
      :reason="openedKnowledgePending"
      staleness
    />
    <div v-if="conventionWithdrawalNote" class="reader-caution" :data-held="reading" data-testid="convention-withdrawn">
      <PhWarning :size="18" aria-hidden="true" />
      <p>
        {{ conventionWithdrawalNote }}
        <UiButton
          v-if="conventionEligible && !conventionFull"
          variant="link"
          size="sm"
          @click="emit('action', 'convention', item)"
          >{{ t("knowledge.conventionReconfirm") }}</UiButton
        >
      </p>
    </div>
    <div v-if="unreadable" class="reader-caution" data-testid="knowledge-unreadable">
      <PhWarning :size="18" aria-hidden="true" />
      <p>{{ unreadable }}</p>
    </div>
    <div v-if="sourceNote" class="reader-caution" data-testid="knowledge-source-state">
      <PhWarning :size="18" aria-hidden="true" />
      <p>{{ sourceNote }}</p>
    </div>
    <div v-if="breadthNote" class="reader-caution">
      <PhWarning :size="18" aria-hidden="true" />
      <p>{{ breadthNote }}</p>
    </div>
    <div v-if="!doubted && laterChanges.length > 0" class="reader-caution" data-testid="knowledge-later-changes">
      <PhWarning :size="18" aria-hidden="true" />
      <p>{{ laterChanges.join(t("common.listSeparator")) }}</p>
    </div>

    <section class="reader-section">
      <h3>{{ t("knowledge.trust") }}</h3>
      <div class="knowledge-reader__trust">
        <span v-if="trustBar.length > 0" class="knowledge-reader__trust-bar" aria-hidden="true"
          ><i v-for="(cell, index) in trustBar" :key="index" :class="`knowledge-reader__cell--${cell}`"></i
        ></span>
        <p
          :class="['reader-text', { 'knowledge-reader__muted': confirmed + contradicted === 0 }]"
          :title="confirmedAt"
          data-testid="knowledge-trust"
        >
          {{ trustSentence }}
        </p>
      </div>
    </section>

    <section v-if="item.appliesTo.length > 0" class="reader-section">
      <h3>{{ t("knowledge.appliesToPaths") }}</h3>
      <p class="knowledge-reader__codes">
        <template v-for="(pattern, index) in item.appliesTo" :key="pattern"
          >{{ index ? t("common.listSeparator") : ""
          }}<code :title="t('knowledge.appliesToPattern', { pattern })">{{ pattern }}</code></template
        >
      </p>
    </section>
    <section v-if="item.sessionId || item.supersedesId" class="reader-section" :data-held="reading">
      <h3>{{ t("knowledge.origin") }}</h3>
      <RelationTree v-if="item.sessionId" :icon="PhBookOpen" :title="item.title" :nodes="origin" />
      <RouterLink v-if="item.supersedesId" :to="knowledgeRoute(item.projectId, item.supersedesId)">{{
        t("knowledge.viewSupersededKnowledge")
      }}</RouterLink>
    </section>
    <section class="reader-section">
      <h3>{{ t("knowledge.tags") }}</h3>
      <p class="reader-text">{{ tags.length > 0 ? tags.join(t("common.listSeparator")) : t("knowledge.noTags") }}</p>
    </section>

    <div class="reader-folds" :data-held="reading">
      <KnowledgeRecordHistory ref="history" :key="item.id" :knowledge-id="item.id" />
      <UiDisclosure
        v-if="item.references.length > 0"
        flat
        heading
        :title="t('knowledge.references')"
        :count="item.references.length"
      >
        <p class="knowledge-reader__codes">
          <template v-for="(reference, index) in item.references" :key="reference"
            >{{ index ? t("common.listSeparator") : "" }}<code>{{ reference }}</code></template
          >
        </p>
      </UiDisclosure>
    </div>
    <RecordFacts :facts="facts" placement="under" :data-held="reading" />
  </article>
</template>

<style scoped>
.knowledge-reader__toolbar {
  position: sticky;
  top: calc(-1 * var(--space-4));
  z-index: 2;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin: calc(-1 * var(--space-4)) 0 var(--space-3);
  background: var(--bg-surface);
}

.knowledge-reader__body {
  white-space: pre-line;
}

.knowledge-reader__card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  margin-top: var(--space-6);
  padding: var(--space-4) var(--space-6);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
}

.knowledge-reader__card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.knowledge-reader__flash,
.knowledge-reader__status {
  margin-top: var(--space-4);
}

.knowledge-reader__fork {
  margin-top: var(--space-6);
}

.knowledge-reader__trust {
  display: grid;
  gap: var(--space-2);
}

.knowledge-reader__muted {
  color: var(--fg-muted);
}

.knowledge-reader__reason {
  font-size: var(--text-lg);
  line-height: 1.8;
}

.knowledge-reader__reason code,
.knowledge-reader__codes code {
  overflow-wrap: anywhere;
}

.knowledge-reader__groups {
  margin: 0;
  padding: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  line-height: 1.5;
  list-style: none;
}

.knowledge-reader__trust-bar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.knowledge-reader__trust-bar i {
  width: 24px;
  height: 8px;
  border-radius: 2px;
}

.knowledge-reader__cell--confirmed {
  background: var(--fg-muted);
}

.knowledge-reader__cell--contradicted {
  border: 1px solid var(--fg-muted);
}
</style>
