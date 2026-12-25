<script setup lang="ts">
import { computed } from "vue";
import { Ban, ChevronDown, ChevronUp, ClipboardCopy, FileDiff, FolderGit2, Link, Link2, Pencil } from "lucide-vue-next";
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
}>();

const emit = defineEmits<{
  previous: [];
  next: [];
  edit: [session: SessionDetail["session"]];
  voidRecord: [target: VoidTarget];
  copyLink: [];
  copyMarkdown: [];
  addLink: [session: SessionDetail["session"]];
  close: [];
}>();

const session = computed(() => props.detail.session);
const verification = computed(() => sessionVerificationVisual(session.value));
const sessionTarget = computed<VoidTarget>(() => ({
  type: "session",
  id: session.value.id,
  sessionId: session.value.id,
  title: session.value.title,
}));
const moreItems = computed(() => [
  { value: "link" as const, label: t("session.addLink"), icon: Link2 },
  ...(session.value.voided
    ? []
    : [{ value: "void" as const, label: t("session.voidSession"), icon: Ban, tone: "danger" as const }]),
]);

function chooseMore(value: "link" | "void"): void {
  if (value === "link") emit("addLink", session.value);
  else emit("voidRecord", sessionTarget.value);
}
</script>

<template>
  <UiSidePanelHeader :title="session.title" :close-label="t('common.close')" @close="emit('close')">
    <template #actions>
      <UiIconButton
        :icon="ChevronUp"
        :label="t('session.previousK')"
        size="sm"
        :disabled="position.index <= 0"
        @click="emit('previous')"
      />
      <UiIconButton
        :icon="ChevronDown"
        :label="t('session.nextJ')"
        size="sm"
        :disabled="position.index < 0 || position.index >= position.total - 1"
        @click="emit('next')"
      />
      <UiIconButton :icon="Pencil" :label="t('session.editSession')" size="sm" @click="emit('edit', session)" />
      <UiIconButton :icon="Link" :label="t('session.copyLink')" size="sm" @click="emit('copyLink')" />
      <UiIconButton :icon="ClipboardCopy" :label="t('session.copyMarkdown')" size="sm" @click="emit('copyMarkdown')" />
      <UiActionMenu
        :label="t('knowledge.more')"
        :items="moreItems"
        align="end"
        size="sm"
        icon-only
        @select="chooseMore"
      />
    </template>
    <div class="session-panel__labels">
      <StatusLabel :status="verification" />
      <UiLabel class="mono">{{ session.id.slice(0, 8) }}</UiLabel>
      <UiLabel :icon="FolderGit2">{{ detail.project.name }}</UiLabel>
      <UiLabel :icon="FileDiff">{{ t("common.files", { value: session.changedFiles.length }) }}</UiLabel>
      <UiLabel v-if="session.voided" tone="danger" :icon="Ban">{{ t("session.voidedLabel") }}</UiLabel>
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
