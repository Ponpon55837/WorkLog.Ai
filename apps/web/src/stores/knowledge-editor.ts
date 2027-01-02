import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { KnowledgeRecord, ProjectRecord, SessionDecisionRecord } from "@work-intelligence/core";
import type { KnowledgeEditorForm, KnowledgeFormField } from "../utils/knowledge-form";

export interface AgentDecisionDraft {
  decision: SessionDecisionRecord;
  project: ProjectRecord;
  idempotencyKey: string;
}

function emptyForm(): KnowledgeEditorForm {
  return { kind: "pattern", title: "", body: "", tags: "", references: "", appliesTo: "", status: "active" };
}

export const useKnowledgeEditorStore = defineStore("knowledge-editor", () => {
  const knowledgeEditor = ref<KnowledgeRecord | null>(null);
  const knowledgeEditorForm = ref<KnowledgeEditorForm>(emptyForm());
  const knowledgeEditorSaving = ref(false);
  const knowledgeEditorError = ref("");
  const knowledgeEditorProject = ref<ProjectRecord | null>(null);
  const knowledgeEditorCreating = ref(false);
  const agentDecisionDraft = ref<AgentDecisionDraft | null>(null);
  const confirmingIds = ref<string[]>([]);

  /** The record as a save found it changed, until the writer of the draft looks at it. */
  const knowledgeEditorNewer = ref<KnowledgeRecord | null>(null);
  /** The record and the draft from before the latest version took the record's place. */
  const knowledgeEditorBeforeLatest = ref<{ item: KnowledgeRecord; form: KnowledgeEditorForm } | null>(null);
  /** The fields where the draft and the latest version differ and nobody chose yet. */
  const knowledgeEditorUndecided = ref<KnowledgeFormField[]>([]);

  const knowledgeEditorOpen = computed(() => Boolean(knowledgeEditor.value || knowledgeEditorCreating.value));

  function forgetConflict(): void {
    knowledgeEditorNewer.value = null;
    knowledgeEditorBeforeLatest.value = null;
    knowledgeEditorUndecided.value = [];
  }

  function $reset(): void {
    knowledgeEditor.value = null;
    knowledgeEditorForm.value = emptyForm();
    knowledgeEditorSaving.value = false;
    knowledgeEditorError.value = "";
    knowledgeEditorProject.value = null;
    knowledgeEditorCreating.value = false;
    agentDecisionDraft.value = null;
    confirmingIds.value = [];
    forgetConflict();
  }

  return {
    knowledgeEditor,
    knowledgeEditorForm,
    knowledgeEditorSaving,
    knowledgeEditorError,
    knowledgeEditorProject,
    knowledgeEditorCreating,
    agentDecisionDraft,
    confirmingIds,
    knowledgeEditorNewer,
    knowledgeEditorBeforeLatest,
    knowledgeEditorUndecided,
    knowledgeEditorOpen,
    forgetConflict,
    $reset,
  };
});
