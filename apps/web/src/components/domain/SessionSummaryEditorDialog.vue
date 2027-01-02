<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed } from "vue";
import { VERIFICATION_STATUSES } from "@work-intelligence/core";
import { TEXT_LIMITS } from "../../utils/text-limits";
import UiButton from "../ui/UiButton.vue";
import UiCheckbox from "../ui/UiCheckbox.vue";
import UiDialog from "../ui/UiDialog.vue";
import UiField from "../ui/UiField.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiTextarea from "../ui/UiTextarea.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import { useDraftBaseline, useDraftGuard } from "../../composables/useDraftGuard";
import { useSessionEditor } from "../../composables/useSessionEditor";
import { toForm } from "../../stores/session-editor";
import { useSessionsStore } from "../../stores/sessions";
import { workSummarySectionLabels } from "../../utils/labels";
import { closesOpenStep, replacesUserDecision } from "../../utils/list-edit-effects";
import { verificationStatus } from "../../utils/status";
import { t } from "../../i18n";

const {
  sessionEditor,
  sessionEditorForm,
  sessionEditorSaving,
  sessionEditorError,
  sessionEditorPrivateBlocks,
  sessionEditorPrivateChoices,
  sessionEditorSetAside,
  closeSessionEditor,
  saveSessionEditor,
} = useSessionEditor();
const { selectedDetail } = storeToRefs(useSessionsStore());

const changed = useDraftBaseline(
  () => Boolean(sessionEditor.value),
  () => [sessionEditorForm.value, sessionEditorPrivateChoices.value],
);
const { requestClose } = useDraftGuard({
  dirty: changed,
  discard: closeSessionEditor,
  busy: () => sessionEditorSaving.value,
});

/** What a save would do to the decisions and the next steps beyond their words, in place of the field's hint. */
const saveEffects = computed<Record<string, string>>(() => {
  const session = sessionEditor.value;
  const detail = selectedDetail.value;
  // The states belong to the lists they were read with: another version's save is refused, so nothing is said of it.
  if (!session || detail?.session.id !== session.id || detail.session.writeRevision !== session.writeRevision)
    return {};
  const { decisions, nextSteps } = sessionEditorForm.value.sections;
  const stored = toForm(session).sections;
  const steps = session.workSummary?.nextSteps ?? [];
  return {
    ...(decisions !== stored.decisions && replacesUserDecision(decisions, detail.decisions)
      ? { decisions: t("session.savesNewDecision") }
      : {}),
    ...(nextSteps !== stored.nextSteps && closesOpenStep(nextSteps, steps, detail.nextStepStatuses)
      ? { nextSteps: t("session.savesNotNeeded") }
      : {}),
  };
});
const sectionHints = computed<Record<string, string>>(() => ({
  nextSteps: t("session.writeOnlyKnownLimitsUnfinished"),
  ...saveEffects.value,
}));
const description = computed(() =>
  t("session.editsThisSessionInPlace", { value: sessionEditor.value?.title ?? "Session" }),
);
// 未回報 stays selectable only while the Session has no reported verification; it cannot be set.
const verificationOptions = computed(() => [
  ...(sessionEditor.value?.verification
    ? []
    : [{ value: "not_supplied" as const, label: t("session.notReportedUnchanged") }]),
  ...VERIFICATION_STATUSES.map((value) => ({ value, label: verificationStatus[value].label })),
]);
const gapsEditable = computed(() => sessionEditorForm.value.verificationStatus !== "not_supplied");

function choosePrivateBlock(key: string, chosen: boolean): void {
  const rest = sessionEditorPrivateChoices.value.filter((item) => item !== key);
  sessionEditorPrivateChoices.value = chosen ? [...rest, key] : rest;
}
</script>

<template>
  <UiDialog
    :open="Boolean(sessionEditor)"
    :title="t('session.editSession')"
    :description="description"
    size="lg"
    :saving="sessionEditorSaving"
    @close="requestClose"
  >
    <form id="session-editor-form" class="session-editor" @submit.prevent="saveSessionEditor">
      <UiFlash v-if="sessionEditorError" tone="danger">{{ sessionEditorError }}</UiFlash>
      <UiFlash
        v-if="sessionEditorSetAside.length > 0"
        tone="attention"
        :title="t('session.setAsideTitle')"
        data-testid="session-editor-set-aside"
      >
        <div v-for="item in sessionEditorSetAside" :key="item.label" class="session-editor__set-aside">
          <span>{{ item.label }}</span>
          <p>{{ item.text }}</p>
        </div>
      </UiFlash>
      <UiFlash
        v-if="sessionEditor?.unreadable?.includes('workSummary')"
        tone="attention"
        :title="t('session.summaryUnreadableTitle')"
        data-testid="session-editor-unreadable"
        >{{ t("session.summaryUnreadableEdit") }}</UiFlash
      >
      <UiField :label="t('session.title')" :hint="t('session.titleEditHint')"
        ><UiTextInput
          v-model="sessionEditorForm.title"
          :label="t('session.title')"
          :maxlength="TEXT_LIMITS.workTitle"
          :stored="sessionEditor?.title"
          required
          autofocus
      /></UiField>
      <UiField :label="t('session.summary')" :hint="t('session.oneSentenceOutcomeFirst')"
        ><UiTextarea
          v-model="sessionEditorForm.summary"
          :rows="3"
          :maxlength="TEXT_LIMITS.workSummary"
          :stored="sessionEditor?.summary"
          required
      /></UiField>
      <UiField
        v-for="section in workSummarySectionLabels"
        :key="section.key"
        :label="section.label"
        :hint="sectionHints[section.key] ?? t('session.oneItemPerLineLeave')"
        ><UiTextarea v-model="sessionEditorForm.sections[section.key]" :rows="3"
      /></UiField>
      <div class="session-editor__verification">
        <UiField :label="t('session.verificationStatus')" :hint="t('session.writeOnlyWhatActuallyHappened')"
          ><UiSelect
            v-model="sessionEditorForm.verificationStatus"
            :label="t('session.verificationStatus')"
            :options="verificationOptions"
        /></UiField>
        <UiField :label="t('session.verificationNotes')" :hint="t('session.optionalWhatActuallyRanThe')"
          ><UiTextarea
            v-model="sessionEditorForm.verificationSummary"
            :rows="2"
            :maxlength="TEXT_LIMITS.verificationSummary"
            :stored="sessionEditor?.verification?.summary"
        /></UiField>
        <UiField v-if="gapsEditable" :label="t('session.verificationGaps')" :hint="t('session.verificationGapsHint')"
          ><UiTextarea v-model="sessionEditorForm.verificationGaps" :rows="3"
        /></UiField>
      </div>
      <UiFlash
        v-if="sessionEditorPrivateBlocks.length > 0"
        tone="attention"
        :title="t('session.privateBlocksTitle')"
        data-testid="session-editor-private-blocks"
      >
        <p>{{ t("session.privateBlocksHint") }}</p>
        <label v-for="block in sessionEditorPrivateBlocks" :key="block.key" class="session-editor__private-choice">
          <UiCheckbox
            :model-value="sessionEditorPrivateChoices.includes(block.key)"
            :label="t('session.hidePrivateBlock', { field: block.label, text: block.text })"
            @update:model-value="choosePrivateBlock(block.key, $event)"
          />
          <span class="session-editor__private-field">{{ block.label }}</span>
          <code :title="block.text">{{ block.shown }}</code>
        </label>
      </UiFlash>
    </form>
    <template #footer>
      <UiButton :disabled="sessionEditorSaving" @click="requestClose">{{ t("common.cancel") }}</UiButton>
      <UiButton variant="primary" type="submit" form="session-editor-form" :loading="sessionEditorSaving">{{
        t("common.saveChanges")
      }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.session-editor {
  display: grid;
  gap: var(--space-4);
}

.session-editor__private-choice {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

/* The field's name never breaks; the text beside it is already the window that tells its block from the others, so it
   wraps whole and is never cut again by the width. */
.session-editor__private-field {
  flex: none;
  white-space: nowrap;
}

.session-editor__private-choice code {
  min-width: 0;
  overflow-wrap: anywhere;
}

.session-editor__set-aside p {
  max-height: 12rem;
  margin: var(--space-1) 0 0;
  overflow-y: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.session-editor__verification {
  display: grid;
  gap: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--border-muted);
}
</style>
