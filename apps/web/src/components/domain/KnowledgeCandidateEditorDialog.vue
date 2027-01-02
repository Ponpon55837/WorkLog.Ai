<script setup lang="ts">
import { computed } from "vue";
import { useDraftBaseline, useDraftGuard } from "../../composables/useDraftGuard";
import { useKnowledgeCandidates } from "../../composables/useKnowledgeCandidates";
import { knowledgeKindLabels } from "../../utils/labels";
import { TEXT_LIMITS } from "../../utils/text-limits";
import UiButton from "../ui/UiButton.vue";
import UiDialog from "../ui/UiDialog.vue";
import UiField from "../ui/UiField.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import UiTextarea from "../ui/UiTextarea.vue";
import { t } from "../../i18n";

const props = defineProps<{ projectRoot?: string }>();

const { candidateEditor, candidateForm, candidateSaving, candidateError, closeCandidateEditor, saveCandidateEditor } =
  useKnowledgeCandidates();

const changed = useDraftBaseline(
  () => Boolean(candidateEditor.value),
  () => candidateForm.value,
);
const { requestClose } = useDraftGuard({
  dirty: changed,
  discard: closeCandidateEditor,
  busy: () => candidateSaving.value,
  subject: ["project"],
});

const kindOptions = Object.entries(knowledgeKindLabels).map(([value, label]) => ({
  value: value as keyof typeof knowledgeKindLabels,
  label,
}));
const description = computed(() =>
  candidateEditor.value?.sessionTitle
    ? t("knowledge.sourceSessionTitle", { sessionTitle: candidateEditor.value.sessionTitle })
    : t("knowledge.candidatesProposedByTheAgent"),
);
</script>

<template>
  <UiDialog
    :open="Boolean(candidateEditor)"
    :title="t('knowledge.editAndAcceptKnowledgeCandidate')"
    :description="description"
    size="lg"
    :saving="candidateSaving"
    @close="requestClose"
  >
    <form
      id="knowledge-candidate-form"
      class="candidate-editor"
      @submit.prevent="saveCandidateEditor(props.projectRoot)"
    >
      <UiFlash v-if="candidateError" tone="danger">{{ candidateError }}</UiFlash>
      <UiField :label="t('knowledge.title')"
        ><UiTextInput
          v-model="candidateForm.title"
          :maxlength="TEXT_LIMITS.knowledgeTitle"
          :stored="candidateEditor?.title"
          required
          autofocus
      /></UiField>
      <UiField :label="t('common.kind')"
        ><UiSelect v-model="candidateForm.kind" :options="kindOptions" :label="t('common.kind')"
      /></UiField>
      <UiField :label="t('common.body')"
        ><UiTextarea
          v-model="candidateForm.body"
          :rows="6"
          :maxlength="TEXT_LIMITS.knowledgeBody"
          :stored="candidateEditor?.body"
          required
      /></UiField>
      <UiField :label="t('knowledge.tags')" :hint="t('knowledge.commaSeparated')"
        ><UiTextInput v-model="candidateForm.tags"
      /></UiField>
      <UiField :label="t('knowledge.appliesToPaths')" :hint="t('knowledge.onePathOrGlobInside')"
        ><UiTextarea v-model="candidateForm.appliesTo" :rows="3" mono
      /></UiField>
    </form>
    <template #footer>
      <UiButton :disabled="candidateSaving" @click="requestClose">{{ t("common.cancel") }}</UiButton>
      <UiButton variant="primary" type="submit" form="knowledge-candidate-form" :loading="candidateSaving">{{
        t("knowledge.acceptAndAddToKnowledge")
      }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.candidate-editor {
  display: grid;
  gap: var(--space-4);
}
</style>
