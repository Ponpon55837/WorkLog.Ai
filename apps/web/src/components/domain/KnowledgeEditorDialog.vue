<script setup lang="ts">
import { computed } from "vue";
import { useDraftBaseline, useDraftGuard } from "../../composables/useDraftGuard";
import { useKnowledgeActions } from "../../composables/useKnowledge";
import { useKnowledgeEditorConflict } from "../../composables/useKnowledgeEditorConflict";
import { knowledgeFieldText, type KnowledgeFormField } from "../../utils/knowledge-form";
import { knowledgeKindLabels, knowledgeStatusLabels } from "../../utils/labels";
import { TEXT_LIMITS } from "../../utils/text-limits";
import UiButton from "../ui/UiButton.vue";
import UiDialog from "../ui/UiDialog.vue";
import UiField from "../ui/UiField.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import UiTextarea from "../ui/UiTextarea.vue";
import KnowledgeLatestField from "./KnowledgeLatestField.vue";
import { t } from "../../i18n";

const {
  knowledgeEditor,
  knowledgeEditorOpen,
  knowledgeEditorCreating,
  knowledgeEditorProject,
  agentDecisionDraft,
  knowledgeEditorForm,
  knowledgeEditorSaving,
  knowledgeEditorError,
  closeKnowledgeEditor,
  saveKnowledge,
} = useKnowledgeActions();
const {
  newer,
  undecided,
  viewed,
  latestForm,
  nothingLeft,
  copyFallback,
  copyDraft,
  selectAll,
  decide,
  takeLatest,
  viewLatest,
  restoreDraft,
} = useKnowledgeEditorConflict();

const changed = useDraftBaseline(
  () => knowledgeEditorOpen.value,
  () => knowledgeEditorForm.value,
);
const { requestClose } = useDraftGuard({
  dirty: changed,
  discard: closeKnowledgeEditor,
  busy: () => knowledgeEditorSaving.value,
});

const kindOptions = Object.entries(knowledgeKindLabels).map(([value, label]) => ({
  value: value as keyof typeof knowledgeKindLabels,
  label,
}));
const statusOptions = Object.entries(knowledgeStatusLabels).map(([value, label]) => ({
  value: value as keyof typeof knowledgeStatusLabels,
  label,
}));
const description = computed(() => {
  if (knowledgeEditorCreating.value) {
    const sourceTitle = agentDecisionDraft.value?.decision.sessionTitle ?? t("common.sourceSession");
    return t("knowledge.savingLinksItToAs", {
      value: knowledgeEditorProject.value?.name ?? t("knowledge.trackedProjectFallback"),
      sourceTitle,
    });
  }
  return t("knowledge.onlyTheCentralRegistryChanges", {
    value: knowledgeEditor.value?.projectName ?? t("knowledge.trackedProjectFallback"),
  });
});
/** What the latest version says in a field, while the choice is open. */
function latestOf(field: KnowledgeFormField): string | undefined {
  return latestForm.value && undecided.value.includes(field) ? knowledgeFieldText(latestForm.value, field) : undefined;
}
</script>

<template>
  <UiDialog
    :open="knowledgeEditorOpen"
    :title="knowledgeEditorCreating ? t('knowledge.turnAgentDecisionIntoKnowledge') : t('knowledge.editKnowledge')"
    :description="description"
    size="lg"
    :saving="knowledgeEditorSaving"
    @close="requestClose"
  >
    <form id="knowledge-editor-form" class="knowledge-editor" @submit.prevent="saveKnowledge">
      <UiFlash v-if="knowledgeEditorError" tone="danger">{{ knowledgeEditorError }}</UiFlash>
      <UiFlash v-if="newer" tone="attention">
        <span>{{ t("knowledge.knowledgeChangedWhileEditing") }}</span>
        <div class="knowledge-editor__actions">
          <UiButton size="sm" @click="viewLatest">{{ t("knowledge.viewLatestVersion") }}</UiButton>
          <UiButton size="sm" @click="copyDraft">{{ t("knowledge.copyDraft") }}</UiButton>
        </div>
      </UiFlash>
      <UiFlash v-else-if="viewed" :tone="undecided.length ? 'attention' : 'success'">
        <span v-if="nothingLeft">{{ t("knowledge.mergeNothingLeft") }}</span>
        <span v-else>{{ t("knowledge.draftBesideLatest") }}</span>
        <span v-if="undecided.length">{{ t("knowledge.differencesRemaining", { count: undecided.length }) }}</span>
        <div class="knowledge-editor__actions">
          <UiButton size="sm" @click="restoreDraft">{{ t("knowledge.restoreMyDraft") }}</UiButton>
          <UiButton size="sm" @click="copyDraft">{{ t("knowledge.copyDraft") }}</UiButton>
        </div>
      </UiFlash>
      <UiField
        v-if="copyFallback && (newer || viewed)"
        :label="t('knowledge.draftTextLabel')"
        :hint="t('knowledge.copyDraftManually')"
      >
        <UiTextarea :model-value="copyFallback" :rows="8" mono readonly @focus="selectAll" />
      </UiField>
      <UiField :label="t('knowledge.title')" :hint="knowledgeEditorCreating ? t('knowledge.titleHint') : undefined"
        ><UiTextInput
          v-model="knowledgeEditorForm.title"
          @update:model-value="decide('title')"
          :maxlength="TEXT_LIMITS.knowledgeTitle"
          :stored="knowledgeEditor?.title"
          :placeholder="knowledgeEditorCreating ? t('knowledge.titlePlaceholder') : undefined"
          required
          :autofocus="!knowledgeEditorCreating"
      /></UiField>
      <KnowledgeLatestField :latest="latestOf('title')" @keep="decide('title')" @use="takeLatest('title')" />
      <div class="knowledge-editor__row">
        <div class="knowledge-editor__field">
          <UiField :label="t('common.kind')"
            ><UiSelect
              v-model="knowledgeEditorForm.kind"
              @update:model-value="decide('kind')"
              :options="kindOptions"
              :label="t('common.kind')"
          /></UiField>
          <KnowledgeLatestField :latest="latestOf('kind')" @keep="decide('kind')" @use="takeLatest('kind')" />
        </div>
        <div class="knowledge-editor__field">
          <UiField :label="t('common.status')" :hint="t('knowledge.archivingDeletesNothingItOnly')"
            ><UiSelect
              v-model="knowledgeEditorForm.status"
              @update:model-value="decide('status')"
              :options="statusOptions"
              :label="t('common.status')"
          /></UiField>
          <KnowledgeLatestField :latest="latestOf('status')" @keep="decide('status')" @use="takeLatest('status')" />
        </div>
      </div>
      <UiField :label="t('common.body')"
        ><UiTextarea
          v-model="knowledgeEditorForm.body"
          @update:model-value="decide('body')"
          :rows="8"
          :maxlength="TEXT_LIMITS.knowledgeBody"
          :stored="knowledgeEditor?.body"
          required
          :autofocus="knowledgeEditorCreating"
      /></UiField>
      <KnowledgeLatestField :latest="latestOf('body')" @keep="decide('body')" @use="takeLatest('body')" />
      <div class="knowledge-editor__row">
        <div class="knowledge-editor__field">
          <UiField :label="t('knowledge.tags')" :hint="t('knowledge.commaSeparated')"
            ><UiTextInput
              v-model="knowledgeEditorForm.tags"
              @update:model-value="decide('tags')"
              placeholder="architecture, registry"
          /></UiField>
          <KnowledgeLatestField :latest="latestOf('tags')" @keep="decide('tags')" @use="takeLatest('tags')" />
        </div>
        <div class="knowledge-editor__field">
          <UiField :label="t('knowledge.references')" :hint="t('knowledge.oneReferencePerLine')"
            ><UiTextarea
              v-model="knowledgeEditorForm.references"
              @update:model-value="decide('references')"
              :rows="3"
              mono
          /></UiField>
          <KnowledgeLatestField
            :latest="latestOf('references')"
            mono
            @keep="decide('references')"
            @use="takeLatest('references')"
          />
        </div>
      </div>
      <UiField :label="t('knowledge.appliesToPaths')" :hint="t('knowledge.onePathOrGlobInsideTheProjectPer')"
        ><UiTextarea v-model="knowledgeEditorForm.appliesTo" @update:model-value="decide('appliesTo')" :rows="3" mono
      /></UiField>
      <KnowledgeLatestField
        :latest="latestOf('appliesTo')"
        mono
        @keep="decide('appliesTo')"
        @use="takeLatest('appliesTo')"
      />
    </form>
    <template #footer>
      <UiButton :disabled="knowledgeEditorSaving" @click="requestClose">{{ t("common.cancel") }}</UiButton>
      <UiButton
        variant="primary"
        type="submit"
        form="knowledge-editor-form"
        :loading="knowledgeEditorSaving"
        :disabled="undecided.length > 0"
        :disabled-reason="
          undecided.length ? t('knowledge.differencesRemaining', { count: undecided.length }) : undefined
        "
      >
        {{ knowledgeEditorCreating ? t("knowledge.createAndLinkKnowledge") : t("common.saveChanges") }}
      </UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.knowledge-editor {
  display: grid;
  gap: var(--space-4);
}

.knowledge-editor__row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}

.knowledge-editor__field {
  display: grid;
  align-content: start;
  gap: var(--space-2);
}

.knowledge-editor__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-1);
}

@media (max-width: 639px) {
  .knowledge-editor__row {
    grid-template-columns: 1fr;
  }
}
</style>
