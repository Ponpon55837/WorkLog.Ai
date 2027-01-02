<script setup lang="ts">
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { useDraftBaseline, useDraftGuard } from "../../composables/useDraftGuard";
import { useRecordVoid } from "../../composables/useRecordVoid";
import { TEXT_LIMITS } from "../../utils/text-limits";
import UiButton from "../ui/UiButton.vue";
import UiDialog from "../ui/UiDialog.vue";
import UiField from "../ui/UiField.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiTextarea from "../ui/UiTextarea.vue";
import SessionVoidImpact from "./SessionVoidImpact.vue";
import { router } from "../../router";
import { t } from "../../i18n";

const { voidTarget, voidReason, voidSaving, voidError, impact, impactFailed, closeVoidDialog, submitVoid } =
  useRecordVoid();

const { requestClose } = useDraftGuard({
  dirty: useDraftBaseline(
    () => Boolean(voidTarget.value),
    () => voidReason.value,
  ),
  discard: closeVoidDialog,
  busy: () => voidSaving.value,
});

const copy = {
  session: {
    title: t("session.voidSession"),
    action: t("common.void"),
    effect: t("session.onceVoidedThisSessionNo"),
  },
  evidence: {
    title: t("session.markEvidenceAsWrong"),
    action: t("session.markAsWrong"),
    effect: t("session.thisEvidenceStaysInThe"),
  },
  diagram: {
    title: t("session.voidDiagram"),
    action: t("common.void"),
    effect: t("session.theDiagramStaysInThe"),
  },
} as const;

const current = computed(() => copy[voidTarget.value?.type ?? "session"]);

/** A link in the list closes the dialog over the page it opens; during a save the dialog stays there by itself. */
async function openCiting(to: RouteLocationRaw): Promise<void> {
  if (voidSaving.value || (await requestClose())) await router.push(to);
}
</script>

<template>
  <UiDialog
    :open="Boolean(voidTarget)"
    :title="current.title"
    :description="voidTarget?.title"
    :busy="voidSaving"
    @close="requestClose"
  >
    <form id="record-void-form" class="record-void" @submit.prevent="submitVoid">
      <UiFlash v-if="voidError" tone="danger">{{ voidError }}</UiFlash>
      <p class="record-void__effect">{{ current.effect }}</p>
      <SessionVoidImpact
        v-if="voidTarget?.type === 'session'"
        :impact="impact"
        :failed="impactFailed"
        @navigate="openCiting"
      />
      <UiField :label="t('session.reasonLabel')" :hint="t('session.eGRecordedByMistake')"
        ><UiTextarea v-model="voidReason" :rows="3" :maxlength="TEXT_LIMITS.voidReason" required autofocus
      /></UiField>
    </form>
    <template #footer>
      <UiButton :disabled="voidSaving" @click="requestClose">{{ t("common.cancel") }}</UiButton>
      <UiButton variant="danger" type="submit" form="record-void-form" :loading="voidSaving">{{
        current.action
      }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.record-void {
  display: grid;
  gap: var(--space-4);
}

.record-void__effect {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  line-height: 1.6;
}
</style>
