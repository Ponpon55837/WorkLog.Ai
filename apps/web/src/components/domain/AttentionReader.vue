<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import {
  PhArrowLeft,
  PhArrowRight,
  PhBellZ,
  PhCaretDown,
  PhCaretUp,
  PhCheck,
  PhDotsThreeVertical,
  PhEyeSlash,
  PhX,
} from "@phosphor-icons/vue";
import type { AttentionItem, UpdateAttentionPreference } from "@work-intelligence/core";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import { useProjectsStore } from "../../stores/projects";
import { attentionKindKeys, attentionReasonKeys, attentionRoute } from "../../utils/attention";
import { attentionKindIcons } from "../../utils/today";
import { formatDate, formatRelative } from "../../utils/format";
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

const { projects } = storeToRefs(useProjectsStore());

const kind = computed(() => t(attentionKindKeys[props.item.kind]));
const title = computed(() => props.item.title || kind.value);
const projectName = computed(
  () =>
    props.item.projectName ||
    projects.value.find((project) => project.id === props.item.projectId)?.name ||
    t("common.allTrackedProjects"),
);
const reason = computed(() =>
  props.waiting
    ? t("attention.waitingForAgent")
    : t(attentionReasonKeys[props.item.reason], { count: props.item.count ?? 1 }),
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
          t("knowledge.reject")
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
      <dl class="attention-reader__facts">
        <div>
          <dt>{{ t("common.project") }}</dt>
          <dd>{{ projectName }}</dd>
        </div>
        <div>
          <dt>{{ t("attention.updatedLabel") }}</dt>
          <dd>
            <time :datetime="item.updatedAt" :title="formatDate(item.updatedAt)">{{
              formatRelative(item.updatedAt)
            }}</time>
          </dd>
        </div>
        <div v-if="(item.count ?? 1) > 1">
          <dt>{{ t("attention.countLabel") }}</dt>
          <dd>{{ item.count }}</dd>
        </div>
        <div v-if="item.preference?.snoozedUntil">
          <dt>{{ t("attention.snoozedLabel") }}</dt>
          <dd>{{ formatDate(item.preference.snoozedUntil) }}</dd>
        </div>
      </dl>
      <UiButton variant="link" :to="attentionRoute(item)" :trailing-icon="PhArrowRight">{{
        t("attention.openSource")
      }}</UiButton>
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

.attention-reader__facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4) var(--space-8);
  margin: 0;
}

.attention-reader__facts dt {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.attention-reader__facts dd {
  margin: 0;
}

@media (max-width: 767px) {
  .attention-reader__position {
    display: none;
  }
}
</style>
