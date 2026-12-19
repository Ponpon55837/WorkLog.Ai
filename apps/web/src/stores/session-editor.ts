import { defineStore } from "pinia";
import { ref } from "vue";
import type { ReportVerificationStatus, WorkSessionRecord, WorkSummarySections } from "@work-intelligence/core";
import { workSummarySectionLabels } from "../utils/labels";

type SectionKey = keyof WorkSummarySections;

export type SessionEditorForm = {
  title: string;
  summary: string;
  sections: Record<SectionKey, string>;
  /** not_supplied means "leave unreported": the API only accepts passed, failed, in_progress, or not_run. */
  verificationStatus: ReportVerificationStatus;
  verificationSummary: string;
  verificationGaps: string;
};

function sectionText(items: readonly string[] | undefined): string {
  return (items ?? []).join("\n");
}

/** Text typed into a field that is not in the form any more, under the label its field shows. */
export type SessionEditorSetAside = { label: string; text: string };

export function toForm(session?: WorkSessionRecord): SessionEditorForm {
  const sections = Object.fromEntries(
    workSummarySectionLabels.map(({ key }) => [key, sectionText(session?.workSummary?.[key])]),
  ) as Record<SectionKey, string>;
  return {
    title: session?.title ?? "",
    summary: session?.summary ?? "",
    sections,
    verificationStatus: session?.verification?.status ?? "not_supplied",
    verificationSummary: session?.verification?.summary ?? "",
    verificationGaps: sectionText(session?.verification?.gaps),
  };
}

export const useSessionEditorStore = defineStore("session-editor", () => {
  const sessionEditor = ref<WorkSessionRecord | null>(null);
  const sessionEditorForm = ref<SessionEditorForm>(toForm());
  const sessionEditorSaving = ref(false);
  const sessionEditorError = ref("");
  /** The private blocks the user chose to hide, as `field:start:end` in the text the field will hold. */
  const sessionEditorPrivateChoices = ref<string[]>([]);
  /** Text the user typed in a field another writer changed too: shown beside the form, never saved from here. */
  const sessionEditorSetAside = ref<SessionEditorSetAside[]>([]);

  function $reset(): void {
    sessionEditor.value = null;
    sessionEditorForm.value = toForm();
    sessionEditorSaving.value = false;
    sessionEditorError.value = "";
    sessionEditorPrivateChoices.value = [];
    sessionEditorSetAside.value = [];
  }

  return {
    sessionEditor,
    sessionEditorForm,
    sessionEditorSaving,
    sessionEditorError,
    sessionEditorPrivateChoices,
    sessionEditorSetAside,
    $reset,
  };
});
