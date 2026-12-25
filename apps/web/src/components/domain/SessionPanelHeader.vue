<script setup lang="ts">
import { computed } from "vue";
import {
  PhProhibit,
  PhCaretDown,
  PhCaretLeft,
  PhCaretUp,
  PhDotsThreeVertical,
  PhMarkdownLogo,
  PhLinkSimple,
  PhPencilSimple,
  PhX,
} from "@phosphor-icons/vue";
import type { SessionDetail } from "@work-intelligence/core";
import type { VoidTarget } from "../../composables/useRecordVoid";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useReaderDock } from "../../composables/useReaderDock";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import { t } from "../../i18n";

const props = defineProps<{
  detail: SessionDetail;
  position: { index: number; total: number };
  /** Where this record stands in the list it was opened from, in words. */
  place: string;
  placeNote?: string;
}>();

const emit = defineEmits<{
  previous: [];
  next: [];
  edit: [session: SessionDetail["session"]];
  voidRecord: [target: VoidTarget];
  copyLink: [];
  copyMarkdown: [];
  close: [];
}>();

const dock = useReaderDock();
const wide = useMediaQuery("(min-width: 768px)");

const session = computed(() => props.detail.session);
const sessionTarget = computed<VoidTarget>(() => ({
  type: "session",
  id: session.value.id,
  sessionId: session.value.id,
  title: session.value.title,
}));
// Rarely used and hard to miss by mistake: voiding sits one click further than the rest of the toolbar.
const moreItems = computed(() => [
  { value: "void", label: t("session.voidSession"), icon: PhProhibit, tone: "danger" as const },
]);
</script>

<template>
  <div class="session-toolbar">
    <!-- A phone shows the record alone, so it says where going back goes. -->
    <UiButton
      v-if="!wide"
      class="session-toolbar__back"
      size="sm"
      variant="invisible"
      :icon="PhCaretLeft"
      @click="emit('close')"
      >{{ t("session.backToList") }}</UiButton
    >
    <span v-if="place && wide" class="session-toolbar__place" :title="placeNote">{{ place }}</span>
    <UiIconButton :icon="PhPencilSimple" :label="t('session.editSession')" size="sm" @click="emit('edit', session)" />
    <UiIconButton :icon="PhLinkSimple" :label="t('session.copyLink')" size="sm" @click="emit('copyLink')" />
    <UiIconButton :icon="PhMarkdownLogo" :label="t('session.copyMarkdown')" size="sm" @click="emit('copyMarkdown')" />
    <UiActionMenu
      v-if="!session.voided"
      :label="t('session.moreActions')"
      :icon="PhDotsThreeVertical"
      :items="moreItems"
      icon-only
      icon-weight="bold"
      size="sm"
      align="end"
      @select="emit('voidRecord', sessionTarget)"
    />
    <UiIconButton
      :icon="PhCaretUp"
      :label="t('session.previousK')"
      size="sm"
      :disabled="position.index <= 0"
      @click="emit('previous')"
    />
    <UiIconButton
      :icon="PhCaretDown"
      :label="t('session.nextJ')"
      size="sm"
      :disabled="position.index < 0 || position.index >= position.total - 1"
      @click="emit('next')"
    />
    <ReaderFullButton />
    <!-- Beside its list the record needs no close button: the list is there, and Esc closes it. -->
    <UiIconButton v-if="wide && !dock" :icon="PhX" :label="t('common.close')" size="sm" @click="emit('close')" />
  </div>
</template>

<style scoped>
.session-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-1);
}

.session-toolbar__back {
  margin-right: auto;
}

.session-toolbar__place {
  margin-right: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}
</style>
