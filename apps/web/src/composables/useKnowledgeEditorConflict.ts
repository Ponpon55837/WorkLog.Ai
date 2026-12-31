import { computed, watch } from "vue";
import { storeToRefs } from "pinia";
import type { KnowledgeRecord } from "@work-intelligence/core";
import { useKnowledgeEditorStore } from "../stores/knowledge-editor";
import { differingFields, knowledgeDraftText, knowledgeFormOf, type KnowledgeFormField } from "../utils/knowledge-form";
import { useDraftCopy } from "./useDraftCopy";

/**
 * What the Knowledge editor does when its record was changed after it opened. The draft stays as it is; once its writer
 * looks at the latest version the save rests on that one, after they chose for each field that still differs.
 */
export function useKnowledgeEditorConflict() {
  const editor = useKnowledgeEditorStore();
  const { knowledgeEditorNewer: newer, knowledgeEditorUndecided: undecided } = storeToRefs(editor);
  const { copyFallback, copyDraft, selectAll } = useDraftCopy(() => knowledgeDraftText(editor.knowledgeEditorForm));

  const viewed = computed(() => Boolean(editor.knowledgeEditorBeforeLatest));
  const latestForm = computed(() => (editor.knowledgeEditor ? knowledgeFormOf(editor.knowledgeEditor) : undefined));
  const nothingLeft = computed(
    () => latestForm.value !== undefined && !differingFields(editor.knowledgeEditorForm, latestForm.value).length,
  );

  function decide(field: KnowledgeFormField): void {
    editor.knowledgeEditorUndecided = undecided.value.filter((left) => left !== field);
  }

  function takeLatest(field: KnowledgeFormField): void {
    if (latestForm.value)
      editor.knowledgeEditorForm = { ...editor.knowledgeEditorForm, [field]: latestForm.value[field] };
    decide(field);
  }

  function viewLatest(): void {
    const item = editor.knowledgeEditor;
    const latest = editor.knowledgeEditorNewer;
    if (!item || !latest) return;
    editor.knowledgeEditorBeforeLatest = { item, form: { ...editor.knowledgeEditorForm } };
    editor.knowledgeEditor = withProjectName(latest, item);
    editor.knowledgeEditorNewer = null;
    editor.knowledgeEditorUndecided = differingFields(editor.knowledgeEditorForm, knowledgeFormOf(latest));
  }

  function restoreDraft(): void {
    const before = editor.knowledgeEditorBeforeLatest;
    if (!before) return;
    editor.knowledgeEditorNewer = editor.knowledgeEditor;
    editor.knowledgeEditor = before.item;
    editor.knowledgeEditorForm = before.form;
    editor.knowledgeEditorBeforeLatest = null;
    editor.knowledgeEditorUndecided = [];
  }

  watch(
    () => editor.knowledgeEditorOpen,
    () => (copyFallback.value = ""),
  );

  return {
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
  };
}

/** The answer of a write leaves the project's name out. */
function withProjectName(latest: KnowledgeRecord, { projectName }: KnowledgeRecord): KnowledgeRecord {
  return projectName === undefined ? latest : { projectName, ...latest };
}
