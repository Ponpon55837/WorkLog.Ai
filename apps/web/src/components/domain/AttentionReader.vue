<script setup lang="ts">
import { computed } from "vue";
import {
  PhArrowLeft,
  PhBellZ,
  PhBookmarkSimple,
  PhChartBar,
  PhDotsThreeVertical,
  PhEyeSlash,
  PhListMagnifyingGlass,
} from "@phosphor-icons/vue";
import { storeToRefs } from "pinia";
import { useRouter } from "vue-router";
import type { AttentionItem, KnowledgeRecord, UpdateAttentionPreference } from "@work-intelligence/core";
import AttentionDetail from "./AttentionDetail.vue";
import AttentionFacts from "./AttentionFacts.vue";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import { useKnowledgeActions } from "../../composables/useKnowledge";
import { useAttentionDetailStore } from "../../stores/attention-detail";
import {
  attentionKindKeys,
  attentionReasonKey,
  attentionRoute,
  knowledgeDoubt,
  outstandingSince,
  outstandingTitle,
} from "../../utils/attention";
import { attentionKindIcons } from "../../utils/today";
import UiStepButtons from "../ui/UiStepButtons.vue";
import { t } from "../../i18n";

/** One attention pointer as a record: the actions that settle it stay in a bar above what it says. */
const props = defineProps<{
  item: AttentionItem;
  view: "visible" | "suppressed";
  waiting: boolean;
  saving: boolean;
  reviewing: boolean;
  /** Place among everything the list shows, from 1; 0 when the pointer is no longer listed. */
  position: number;
  total: number;
  /** Offers the way back to the list, where the list is not beside the reader. */
  back?: boolean;
  /** What went wrong saving the display of this reminder; said here because the list may not be on screen. */
  error?: string;
}>();

const emit = defineEmits<{
  review: [reviewStatus: "confirmed" | "rejected"];
  confirmKnowledge: [knowledge: KnowledgeRecord];
  complete: [itemId: string];
  preference: [action: UpdateAttentionPreference["action"]];
  step: [delta: number];
  back: [];
  retry: [];
  /** The week's overview opens from this menu: its button beside the week link read as a second arrow. */
  overview: [];
}>();

const router = useRouter();
const { answer } = storeToRefs(useAttentionDetailStore());
const { openKnowledgeEditor, openAgentDecisionEditor } = useKnowledgeActions();

// What has been read can lag a step behind the pointer on screen, so it only counts when it is this pointer's.
const knowledge = computed(() =>
  answer.value?.kind === "knowledge" && answer.value.knowledge.id === props.item.sourceId
    ? answer.value.knowledge
    : undefined,
);
/** The waiting decision itself and its project, once its Session has been read. */
const decision = computed(() => {
  if (props.item.kind !== "decision" || answer.value?.kind !== "decision") return;
  const { decisions, project } = answer.value.detail;
  const found = decisions.find((entry) => entry.id === props.item.sourceId);
  return found && { found, project };
});
const openItem = computed(() => {
  if (props.item.kind !== "outstanding" || answer.value?.kind !== "outstanding" || answer.value.total !== 1) return;
  const [only] = answer.value.items;
  return only?.projectId === props.item.projectId ? only : undefined;
});
const kind = computed(() => t(attentionKindKeys[props.item.kind]));
const title = computed(() =>
  props.item.kind === "outstanding" ? outstandingTitle(props.item, openItem.value) : props.item.title || kind.value,
);
const reason = computed(() => {
  if (props.waiting) return t("attention.waitingForAgent");
  // Of several, the title has the count and the facts have the time, so there is nothing left to say here.
  if (props.item.kind === "outstanding")
    return (props.item.count ?? 1) > 1 ? "" : outstandingSince(props.item, openItem.value);
  const doubt = knowledge.value ? knowledgeDoubt(knowledge.value) : "";
  return doubt || t(attentionReasonKey(props.item, props.item.reason), { count: props.item.count ?? 1 });
});
const canReview = computed(
  () =>
    props.view === "visible" &&
    props.item.kind === "decision" &&
    props.item.reason === "pending" &&
    Boolean(props.item.projectId),
);
const restorable = computed(() => props.view === "suppressed" && Boolean(props.item.preference));
const hideable = computed(() => props.view !== "suppressed" && Boolean(props.item.preference));
// Where nothing in the text links to the list, the way there waits in the menu.
const listLabel = computed(() => {
  if (props.item.kind === "decision") return t("attention.detail.openDecisions");
  if (props.item.kind === "knowledge") return t("attention.detail.openKnowledge");
  return openItem.value ? t("attention.detail.openOutstanding") : "";
});
const menuItems = computed(() => [
  ...(listLabel.value ? [{ value: "open" as const, label: listLabel.value, icon: PhListMagnifyingGlass }] : []),
  ...(hideable.value ? [{ value: "hide" as const, label: t("attention.hide"), icon: PhEyeSlash }] : []),
  { value: "overview" as const, label: t("dashboard.openOverview"), icon: PhChartBar },
]);

function choose(value: "open" | "hide" | "overview"): void {
  if (value === "overview") emit("overview");
  else if (value === "hide") emit("preference", "hide");
  else void router.push(attentionRoute(props.item));
}
</script>

<template>
  <article class="attention-reader" data-testid="attention-reader">
    <div class="attention-reader__bar" data-reader-bar>
      <UiButton v-if="back" variant="invisible" :icon="PhArrowLeft" @click="emit('back')">{{
        t("attention.backToList")
      }}</UiButton>
      <template v-if="canReview">
        <UiButton variant="primary" :loading="reviewing" :disabled="reviewing" @click="emit('review', 'confirmed')">{{
          t("common.confirm")
        }}</UiButton>
        <UiButton :disabled="reviewing" @click="emit('review', 'rejected')">{{
          t("knowledge.overturnDecision")
        }}</UiButton>
      </template>
      <template v-if="knowledge && view === 'visible'">
        <UiButton
          variant="primary"
          :loading="reviewing"
          :disabled="reviewing"
          @click="emit('confirmKnowledge', knowledge)"
          >{{ t("attention.stillHolds") }}</UiButton
        >
        <UiButton :disabled="reviewing" @click="openKnowledgeEditor(knowledge)">{{
          t("attention.updateContent")
        }}</UiButton>
      </template>
      <UiButton
        v-if="openItem && view === 'visible'"
        variant="primary"
        :loading="reviewing"
        :disabled="reviewing"
        @click="emit('complete', openItem.id)"
        >{{ t("attention.markDone") }}</UiButton
      >
      <UiButton v-if="restorable" :disabled="saving" @click="emit('preference', 'restore')">{{
        t("attention.restore")
      }}</UiButton>
      <!-- One group, so a narrow bar moves it down whole instead of splitting the arrows. -->
      <div class="attention-reader__tools">
        <span v-if="position" class="attention-reader__position">{{
          t("attention.position", { index: position, total })
        }}</span>
        <UiIconButton
          v-if="canReview && decision"
          :icon="PhBookmarkSimple"
          :label="t('knowledge.turnIntoKnowledge')"
          @click="openAgentDecisionEditor(decision.found, decision.project)"
        />
        <UiIconButton
          v-if="hideable"
          :icon="PhBellZ"
          :label="t('attention.snooze')"
          :disabled="saving"
          @click="emit('preference', 'snooze')"
        />
        <UiActionMenu
          :label="t('attention.preferenceActions')"
          :items="menuItems"
          :icon="PhDotsThreeVertical"
          icon-only
          align="end"
          @select="choose"
        />
        <UiStepButtons
          :previous-label="t('attention.previous')"
          :next-label="t('attention.next')"
          :has-previous="position > 1"
          :has-next="position > 0 && position < total"
          @previous="emit('step', -1)"
          @next="emit('step', 1)"
        />
        <ReaderFullButton />
      </div>
    </div>
    <div class="attention-reader__columns">
      <div class="attention-reader__body">
        <UiFlash v-if="error" tone="danger"
          >{{ error
          }}<template #actions
            ><UiButton size="sm" @click="emit('retry')">{{ t("common.refresh") }}</UiButton></template
          ></UiFlash
        >
        <UiFlash v-if="!position" tone="attention">{{ t("attention.leftTheList") }}</UiFlash>
        <div class="reader-head">
          <p class="reader-kicker">
            <component :is="attentionKindIcons[item.kind]" :size="18" aria-hidden="true" />{{ kind }}
          </p>
          <h2 class="reader-title reader-title--major">{{ title }}</h2>
        </div>
        <p v-if="reason" class="attention-reader__reason">{{ reason }}{{ t("common.sentenceEnd") }}</p>
        <AttentionFacts class="attention-reader__facts" :item="item" />
        <AttentionDetail :item="item" />
      </div>
      <aside class="attention-reader__side"><AttentionFacts :item="item" /></aside>
    </div>
  </article>
</template>

<style scoped>
.attention-reader__bar {
  position: sticky;
  top: calc(-1 * var(--space-4));
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin: calc(-1 * var(--space-4)) calc(-1 * var(--space-6)) 0;
  padding-inline: var(--space-6);
  background: var(--bg-surface);
}

.attention-reader__tools :deep(button:disabled) {
  opacity: 0.4;
}

.attention-reader__tools {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-left: auto;
}

.attention-reader__position {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.attention-reader__body {
  display: grid;
  justify-items: start;
  align-content: start;
  gap: var(--space-3);
  width: 100%;
  max-width: 640px;
  min-width: 0;
  margin: 0 auto;
  padding-top: var(--space-3);
  overflow-wrap: anywhere;
}

.attention-reader__reason {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-lg);
}

.attention-reader__side {
  display: none;
}

/* Wide enough, the facts stand beside the title and stay while the text scrolls; the toolbar spans both. */
@container workbench-reader (min-width: 950px) {
  .attention-reader__columns {
    display: grid;
    grid-template-columns: minmax(0, 640px) 176px;
    justify-content: center;
    column-gap: var(--space-12);
  }

  .attention-reader__side {
    display: block;
    position: sticky;
    top: 56px;
    align-self: start;
    padding-top: calc(var(--space-4) + var(--space-1));
  }

  .attention-reader__side :deep(.attention-facts) {
    flex-direction: column;
  }

  .attention-reader__facts {
    display: none;
  }
}

/* The wide window's two columns, the ones every reader splits into. */
@container workbench-reader (min-width: 1100px) {
  /* The bar reaches a little past the text on both sides, as far as the buttons' own padding. */
  .attention-reader__bar {
    padding-inline: calc(var(--space-6) - var(--space-1));
  }

  .attention-reader__columns {
    grid-template-columns: minmax(0, 800px) clamp(320px, 36%, 520px);
    justify-content: space-between;
  }

  .attention-reader__body {
    max-width: 800px;
    margin: 0;
  }
}

/* One row on a phone: the arrows stay beside the actions. */
@media (max-width: 767px) {
  .attention-reader__bar {
    gap: var(--space-1);
    padding-inline: var(--space-3);
  }

  .attention-reader__tools {
    gap: var(--space-1);
  }

  .attention-reader__position {
    display: none;
  }
}
</style>
