import { storeToRefs } from "pinia";
import type {
  DecideKnowledgeCandidateInput,
  KnowledgeCandidate,
  KnowledgeCandidateRequest,
  ProjectRecord,
} from "@work-intelligence/core";
import { useKnowledgeStore } from "../stores/knowledge";
import { useKnowledgeCandidateEditorStore, type CandidateForm } from "../stores/knowledge-candidate-editor";
import { errorMessage } from "../utils/format";
import { outsidePathNotice, refusedEntriesNotice, splitKnowledgeValues, TAG_SEPARATORS } from "../utils/knowledge-form";
import { confirmAction } from "./useConfirm";
import { markedName } from "../utils/record-mark";
import { useToast } from "./useToast";
import { t } from "../i18n";
import { useProjectsStore } from "../stores/projects";

type CandidateEdits = Omit<NonNullable<DecideKnowledgeCandidateInput["edits"]>, "references">;

const stoppedRequestIds = new Set<string>();

async function requestCandidates(project: ProjectRecord, refreshProjectRoot?: string): Promise<void> {
  const { showToast } = useToast();
  if (useKnowledgeStore().candidateRequesting) return;
  try {
    const result = await useKnowledgeStore().requestKnowledgeCandidates(project.rootPath, refreshProjectRoot);
    if (result.outcome === "knowledge_candidates_not_needed") {
      showToast(result.reason);
    } else if (result.outcome === "skipped") {
      showToast(result.reason, "danger");
    } else {
      showToast(
        result.duplicate
          ? t("knowledge.alreadyHasARequestWaiting", { name: useProjectsStore().displayName(project.id, project.name) })
          : t(result.request.unreadable ? "unreadable.requestCreated" : "knowledge.createdASynthesisRequestFor", {
              name: useProjectsStore().displayName(project.id, project.name),
              length: result.request.sourceSessionIds.length,
            }),
      );
    }
  } catch (error) {
    showToast(errorMessage(error, t("common.couldNotCreateTheRequest")), "danger");
  }
}

async function cancelCandidateRequest(request: KnowledgeCandidateRequest): Promise<void> {
  const { showToast } = useToast();
  if (useKnowledgeStore().candidateRequesting) return;
  stoppedRequestIds.add(request.id);
  try {
    const result = await useKnowledgeStore().cancelKnowledgeCandidateRequest(request.id);
    if (result.outcome === "knowledge_candidate_request_cancelled") {
      showToast(
        t("knowledge.candidateRequestStopped", {
          name: useProjectsStore().displayName(request.projectId, request.projectName ?? ""),
        }),
      );
    } else {
      stoppedRequestIds.delete(request.id);
      showToast(result.outcome === "skipped" ? result.reason : t("knowledge.candidateRequestNotStopped"), "danger");
    }
  } catch (error) {
    stoppedRequestIds.delete(request.id);
    showToast(errorMessage(error, t("knowledge.candidateRequestNotStopped")), "danger");
  }
}

function wasStoppedByUser(requestId: string): boolean {
  return stoppedRequestIds.has(requestId);
}

function isDeciding(id: string): boolean {
  return useKnowledgeCandidateEditorStore().decidingIds.includes(id);
}

async function decide(
  candidate: KnowledgeCandidate,
  decision: "accept" | "reject",
  refreshProjectRoot?: string,
  edits?: DecideKnowledgeCandidateInput["edits"],
): Promise<boolean> {
  const { showToast } = useToast();
  const editorStore = useKnowledgeCandidateEditorStore();
  if (isDeciding(candidate.id)) return false;
  editorStore.decidingIds = [...editorStore.decidingIds, candidate.id];
  try {
    const result = await useKnowledgeStore().decideKnowledgeCandidate(
      { candidateId: candidate.id, decision, edits },
      refreshProjectRoot,
    );
    if (result.outcome === "already_decided") {
      showToast(t("knowledge.thisCandidateHasAlreadyBeen"));
    } else if (result.outcome === "skipped_source_voided") {
      showToast(t("knowledge.candidateSourceVoided"), "danger");
      return false;
    } else if (result.outcome !== "knowledge_candidate_decided") {
      showToast(result.outcome === "not_found" ? t("knowledge.candidateNotFound") : result.reason, "danger");
      return false;
    } else {
      showToast(decision === "accept" ? t("knowledge.addedToKnowledge") : t("knowledge.candidateRejected"));
    }
  } catch (error) {
    showToast(errorMessage(error, t("knowledge.couldNotHandleThisCandidate")), "danger");
    return false;
  } finally {
    editorStore.decidingIds = editorStore.decidingIds.filter((id) => id !== candidate.id);
  }
  return true;
}

function acceptCandidate(candidate: KnowledgeCandidate, refreshProjectRoot?: string): Promise<boolean> {
  const notice = outsidePathNotice(candidate.appliesTo);
  if (!notice) return decide(candidate, "accept", refreshProjectRoot);
  useToast().showToast(notice, "danger");
  return Promise.resolve(false);
}

/** Resolves true when the candidate was rejected. */
async function rejectCandidate(candidate: KnowledgeCandidate, refreshProjectRoot?: string): Promise<boolean> {
  const confirmed = await confirmAction({
    title: t("knowledge.rejectThisCandidate"),
    message: t("knowledge.willNotBecomeKnowledgeAnd", {
      title: markedName(candidate.title, { time: candidate.createdAt }),
    }),
    confirmLabel: t("knowledge.reject"),
    danger: true,
  });
  return confirmed && (await decide(candidate, "reject", refreshProjectRoot));
}

function candidateFormOf(candidate: KnowledgeCandidate): CandidateForm {
  return {
    kind: candidate.kind,
    title: candidate.title,
    body: candidate.body,
    tags: candidate.tags.join(", "),
    appliesTo: candidate.appliesTo.join("\n"),
  };
}

/** Only what its reader changed: the rest is accepted as it was proposed. */
function candidateEdits(form: CandidateForm, candidate: KnowledgeCandidate): CandidateEdits {
  const proposed = candidateFormOf(candidate);
  const edits: Required<CandidateEdits> = {
    kind: form.kind,
    title: form.title.trim(),
    body: form.body.trim(),
    tags: splitKnowledgeValues(form.tags, TAG_SEPARATORS),
    appliesTo: splitKnowledgeValues(form.appliesTo),
  };
  const changed = (Object.keys(proposed) as Array<keyof CandidateForm>).filter((key) => form[key] !== proposed[key]);
  return Object.fromEntries(changed.map((key) => [key, edits[key]]));
}

function openCandidateEditor(candidate: KnowledgeCandidate): void {
  useKnowledgeCandidateEditorStore().candidateEditor = candidate;
  useKnowledgeCandidateEditorStore().candidateForm = candidateFormOf(candidate);
  useKnowledgeCandidateEditorStore().candidateError = "";
}

function closeCandidateEditor(): void {
  if (!useKnowledgeCandidateEditorStore().candidateSaving) useKnowledgeCandidateEditorStore().candidateEditor = null;
}

async function saveCandidateEditor(refreshProjectRoot?: string): Promise<void> {
  const candidate = useKnowledgeCandidateEditorStore().candidateEditor;
  const form = useKnowledgeCandidateEditorStore().candidateForm;
  if (!candidate) return;
  if (!form.title.trim() || !form.body.trim()) {
    useKnowledgeCandidateEditorStore().candidateError = t("knowledge.titleAndBodyCannotBe");
    return;
  }
  const edits = candidateEdits(form, candidate);
  useKnowledgeCandidateEditorStore().candidateError =
    outsidePathNotice(edits.appliesTo ?? candidate.appliesTo) || refusedEntriesNotice(edits);
  if (useKnowledgeCandidateEditorStore().candidateError) return;
  useKnowledgeCandidateEditorStore().candidateSaving = true;
  const accepted = await decide(candidate, "accept", refreshProjectRoot, edits);
  useKnowledgeCandidateEditorStore().candidateSaving = false;
  if (accepted) useKnowledgeCandidateEditorStore().candidateEditor = null;
}

function loadCandidates(projectRoot?: string): Promise<void> {
  return useKnowledgeStore().loadCandidates(projectRoot);
}

function refreshCandidates(projectRoot?: string): Promise<void> {
  return useKnowledgeStore().loadCandidates(projectRoot, true);
}

export function useKnowledgeCandidates() {
  const { candidateEditor, candidateForm, candidateSaving, candidateError } = storeToRefs(
    useKnowledgeCandidateEditorStore(),
  );
  const {
    candidates,
    openCandidateRequests,
    elsewhereCandidateRequests,
    candidatesLoading,
    candidatesError,
    candidateRequesting,
  } = storeToRefs(useKnowledgeStore());

  return {
    candidates,
    openCandidateRequests,
    elsewhereCandidateRequests,
    candidatesLoading,
    candidatesError,
    candidateRequesting,
    candidateEditor,
    candidateForm,
    candidateSaving,
    candidateError,
    loadCandidates,
    refreshCandidates,
    requestCandidates,
    cancelCandidateRequest,
    wasStoppedByUser,
    isDeciding,
    acceptCandidate,
    rejectCandidate,
    openCandidateEditor,
    closeCandidateEditor,
    saveCandidateEditor,
  };
}
