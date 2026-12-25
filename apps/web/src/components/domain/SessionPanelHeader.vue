<script setup lang="ts">
import { computed } from "vue";
import {
  PhProhibit,
  PhCaretDown,
  PhCaretUp,
  PhDotsThreeVertical,
  PhMarkdownLogo,
  PhGitDiff,
  PhFolder,
  PhLinkSimple,
  PhPencilSimple,
  PhArrowsIn,
  PhArrowsOut,
} from "@phosphor-icons/vue";
import type { SessionDetail } from "@work-intelligence/core";
import type { VoidTarget } from "../../composables/useRecordVoid";
import { sessionVerificationVisual } from "../../utils/status";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSidePanelHeader from "../ui/UiSidePanelHeader.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

const props = defineProps<{
  detail: SessionDetail;
  position: { index: number; total: number };
  /** Whether the docked panel takes the whole row; null when it covers the page and there is nothing to widen. */
  full?: boolean | null;
}>();

const emit = defineEmits<{
  previous: [];
  next: [];
  edit: [session: SessionDetail["session"]];
  voidRecord: [target: VoidTarget];
  copyLink: [];
  copyMarkdown: [];
  close: [];
  toggleFull: [];
}>();

const session = computed(() => props.detail.session);
const verification = computed(() => sessionVerificationVisual(session.value));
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
  <UiSidePanelHeader :title="session.title" :close-label="t('common.close')" @close="emit('close')">
    <template #actions>
      <UiIconButton
        v-if="full !== null && full !== undefined"
        :icon="full ? PhArrowsIn : PhArrowsOut"
        :label="full ? t('session.exitFullPage') : t('session.fullPage')"
        size="sm"
        @click="emit('toggleFull')"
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
    </template>
    <div class="session-panel__labels">
      <StatusLabel :status="verification" />
      <UiLabel class="mono">{{ session.id.slice(0, 8) }}</UiLabel>
      <UiLabel :icon="PhFolder">{{ detail.project.name }}</UiLabel>
      <UiLabel :icon="PhGitDiff">{{ t("common.files", { value: session.changedFiles.length }) }}</UiLabel>
      <UiLabel v-if="session.voided" tone="danger" :icon="PhProhibit">{{ t("session.voidedLabel") }}</UiLabel>
    </div>
  </UiSidePanelHeader>
</template>

<style scoped>
.session-panel__labels {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
