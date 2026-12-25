<script setup lang="ts">
import { computed } from "vue";
import {
  PhArrowLeft,
  PhBellZ,
  PhCaretDown,
  PhCaretUp,
  PhCheck,
  PhDotsThreeVertical,
  PhEyeSlash,
  PhX,
} from "@phosphor-icons/vue";
import type { AttentionItem, UpdateAttentionPreference } from "@work-intelligence/core";
import AttentionDetail from "./AttentionDetail.vue";
import AttentionFacts from "./AttentionFacts.vue";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import { attentionKindKeys, attentionReasonKey } from "../../utils/attention";
import { attentionKindIcons } from "../../utils/today";
import { t } from "../../i18n";

/** One attention pointer as a record: the actions that settle it stay in a bar above what it says. */
const props = defineProps<{
  item: AttentionItem;
  view: "visible" | "suppressed";
  waiting: boolean;
  saving: boolean;
  reviewing: boolean;
  /** Place among the rows on this page, from 1; 0 when the pointer is no longer listed. */
  position: number;
  total: number;
  /** Offers the way back to the list, where the list is not beside the reader. */
  back?: boolean;
  /** What went wrong saving the display of this reminder; said here because the list may not be on screen. */
  error?: string;
}>();

const emit = defineEmits<{
  review: [reviewStatus: "confirmed" | "rejected"];
  preference: [action: UpdateAttentionPreference["action"]];
  step: [delta: number];
  back: [];
  retry: [];
}>();

const kind = computed(() => t(attentionKindKeys[props.item.kind]));
const title = computed(() => props.item.title || kind.value);
const reason = computed(() =>
  props.waiting
    ? t("attention.waitingForAgent")
    : t(attentionReasonKey(props.item, props.item.reason), { count: props.item.count ?? 1 }),
);
const canReview = computed(
  () =>
    props.view === "visible" &&
    props.item.kind === "decision" &&
    props.item.reason === "pending" &&
    Boolean(props.item.projectId),
);
const restorable = computed(() => props.view === "suppressed" && Boolean(props.item.preference));
const hideable = computed(() => props.view !== "suppressed" && Boolean(props.item.preference));
const menuItems = computed(() => [{ value: "hide" as const, label: t("attention.hide"), icon: PhEyeSlash }]);
</script>

<template>
  <article class="attention-reader" data-testid="attention-reader">
    <div class="attention-reader__bar">
      <UiButton v-if="back" variant="invisible" :icon="PhArrowLeft" @click="emit('back')">{{
        t("attention.backToList")
      }}</UiButton>
      <template v-if="canReview">
        <UiButton
          variant="primary"
          :icon="PhCheck"
          :loading="reviewing"
          :disabled="reviewing"
          @click="emit('review', 'confirmed')"
          >{{ t("common.confirm") }}</UiButton
        >
        <UiButton :icon="PhX" :disabled="reviewing" @click="emit('review', 'rejected')">{{
          t("knowledge.overturnDecision")
        }}</UiButton>
      </template>
      <UiButton v-if="restorable" :disabled="saving" @click="emit('preference', 'restore')">{{
        t("attention.restore")
      }}</UiButton>
      <span class="attention-reader__gap"></span>
      <span v-if="position" class="attention-reader__position">{{
        t("attention.position", { index: position, total })
      }}</span>
      <UiIconButton
        v-if="hideable"
        :icon="PhBellZ"
        :label="t('attention.snooze')"
        :disabled="saving"
        @click="emit('preference', 'snooze')"
      />
      <UiActionMenu
        v-if="hideable"
        :label="t('attention.preferenceActions')"
        :items="menuItems"
        :icon="PhDotsThreeVertical"
        icon-only
        align="end"
        @select="emit('preference', $event)"
      />
      <UiIconButton
        :icon="PhCaretUp"
        :label="t('attention.previous')"
        :disabled="position <= 1"
        @click="emit('step', -1)"
      />
      <UiIconButton
        :icon="PhCaretDown"
        :label="t('attention.next')"
        :disabled="!position || position >= total"
        @click="emit('step', 1)"
      />
    </div>
    <div class="attention-reader__body">
      <UiFlash v-if="error" tone="danger"
        >{{ error
        }}<template #actions
          ><UiButton size="sm" @click="emit('retry')">{{ t("common.refresh") }}</UiButton></template
        ></UiFlash
      >
      <UiFlash v-if="!position" tone="attention">{{ t("attention.leftTheList") }}</UiFlash>
      <div class="attention-reader__kind">
        <component :is="attentionKindIcons[item.kind]" :size="18" aria-hidden="true" />{{ kind }}
      </div>
      <h2 class="attention-reader__title">{{ title }}</h2>
      <p class="attention-reader__reason">{{ reason }}</p>
      <AttentionFacts class="attention-reader__facts" :item="item" />
      <AttentionDetail :item="item" />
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
  min-height: 56px;
  margin: calc(-1 * var(--space-4)) calc(-1 * var(--space-6)) 0;
  padding: var(--space-2) var(--space-6);
  background: var(--bg-surface);
}

.attention-reader__gap {
  flex: 1;
}

.attention-reader__position {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.attention-reader__body {
  display: grid;
  justify-items: start;
  gap: var(--space-3);
  max-width: 640px;
  margin: 0 auto;
  padding-top: var(--space-3);
  overflow-wrap: anywhere;
}

.attention-reader__kind {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.attention-reader__title {
  margin: 0;
  font-size: var(--text-2xl);
  line-height: 1.3;
}

.attention-reader__reason {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-lg);
}

/* Where the reader splits, the facts stand in the column beside it instead. */
@container workbench-reader (min-width: 900px) {
  .attention-reader__facts {
    display: none;
  }
}

@media (max-width: 767px) {
  .attention-reader__position {
    display: none;
  }
}
</style>
