import { storeToRefs } from "pinia";
import { contradictionsShown, knowledgeSeenOf } from "@work-intelligence/core";
import type {
  KnowledgeAuditRecord,
  KnowledgeRecord,
  KnowledgeStatus,
  ProjectRecord,
  ReviewSessionDecisionResult,
  SessionDecisionRecord,
  UpdatedKnowledgeResult,
  UpdateKnowledgeByPersonResult,
} from "@work-intelligence/core";
import { useKnowledgeStore, type KnowledgeChanges } from "../stores/knowledge";
import { useProjectsStore } from "../stores/projects";
import { useSessionsStore } from "../stores/sessions";
import { useSessionDecisionsStore } from "../stores/session-decisions";
import { useKnowledgeEditorStore, type AgentDecisionDraft } from "../stores/knowledge-editor";
import { errorMessage } from "../utils/format";
import {
  changedValues,
  knowledgeFieldLabels,
  knowledgeFormWords,
  knowledgeFormOf,
  holdsContent,
  refusedEntriesNotice,
  type KnowledgeEditorForm,
} from "../utils/knowledge-form";
import { appliesToBreadthNotice, withConventionPutBack } from "../utils/knowledge-trust";
import { decisionPromotedText, decisionReviewLabels } from "../utils/labels";
import { ownEntry } from "../utils/own-entry";
import { useApi } from "./useApi";
import { useToast } from "./useToast";
import { t } from "../i18n";

let latestEditorOpen = 0;

function knowledgeProject(item: KnowledgeRecord): ProjectRecord | undefined {
  return useProjectsStore().projects.find((project) => project.id === item.projectId);
}

/** Why nothing was written. */
function unwritten(result: Exclude<UpdateKnowledgeByPersonResult, { outcome: "knowledge_updated" }>): string {
  switch (result.outcome) {
    case "version_conflict":
      return t("knowledge.changedSinceRead");
    case "rejected":
      return t("knowledge.thisKnowledgeWasReplaced");
    case "not_found":
      return t("knowledge.thisKnowledgeNoLongerExists");
    default:
      return result.reason;
  }
}

/** `text`, what became of the mark of a restored record, and that the version it replaces lost its own. */
function restoredMessage(text: string, { convention, warningCodes }: UpdatedKnowledgeResult): string {
  const said = withConventionPutBack(text, convention);
  return warningCodes?.includes("convention_withdrawn") ? said + t("knowledge.replacedConventionEnded") : said;
}

/** Writes changes of a record as `item` shows it; one changed since goes to `onNewer`, or is only told of. */
async function patchKnowledge(
  item: KnowledgeRecord,
  changes: KnowledgeChanges,
  onNewer?: (latest: KnowledgeRecord) => void,
): Promise<UpdatedKnowledgeResult | null> {
  const { showToast } = useToast();
  const project = knowledgeProject(item);
  if (!project) {
    showToast(t("knowledge.knowledgeProjectNotFound"));
    return null;
  }
  try {
    const result = await useKnowledgeStore().updateKnowledge({
      knowledgeId: item.id,
      projectRoot: project.rootPath,
      ...changes,
      basedOn: knowledgeSeenOf(item),
      shownAt: item.updatedAt,
    });
    if (result.outcome === "knowledge_updated") return result;
    if (result.outcome === "version_conflict" && onNewer) onNewer(result.knowledge);
    else showToast(unwritten(result));
    return null;
  } catch (error) {
    showToast(errorMessage(error, t("knowledge.couldNotUpdateKnowledge")));
    return null;
  }
}

function openKnowledgeEditor(item: KnowledgeRecord): void {
  useKnowledgeEditorStore().knowledgeEditor = item;
  useKnowledgeEditorStore().knowledgeEditorProject = knowledgeProject(item) ?? null;
  useKnowledgeEditorStore().knowledgeEditorCreating = false;
  useKnowledgeEditorStore().agentDecisionDraft = null;
  useKnowledgeEditorStore().knowledgeEditorForm = knowledgeFormOf(item);
  useKnowledgeEditorStore().knowledgeEditorError = "";
  useKnowledgeEditorStore().forgetConflict();
}

/**
 * Opens the editor of one Knowledge by its id and project, wherever the Knowledge list stands: one read of the record by
 * its key, never a walk of the list. Only the latest call opens; a refusal names its reason and changes nothing else.
 */
async function openKnowledgeEditorById(projectId: string | undefined, knowledgeId: string): Promise<boolean> {
  const request = ++latestEditorOpen;
  const { showToast } = useToast();
  const lookup = await useProjectsStore().findTrackedProject(projectId);
  if (request !== latestEditorOpen) return false;
  if (lookup.outcome !== "tracked") {
    showToast(
      lookup.outcome === "unchecked"
        ? t("knowledge.couldNotCheckKnowledgeProject")
        : t("knowledge.knowledgeProjectNotFound"),
      "danger",
    );
    return false;
  }
  try {
    const result = await useApi().client.getKnowledgeHistory(knowledgeId, {
      projectRoot: lookup.project.rootPath,
      limit: 1,
    });
    if (request !== latestEditorOpen) return false;
    if (result.outcome === "knowledge_history" && result.knowledge.projectId === lookup.project.id) {
      openKnowledgeEditor(result.knowledge);
      return true;
    }
    showToast(result.outcome === "skipped" ? result.reason : t("knowledge.knowledgeGone"), "danger");
  } catch (error) {
    if (request === latestEditorOpen) showToast(errorMessage(error, t("knowledge.couldNotLoadTheKnowledge")), "danger");
  }
  return false;
}

function openAgentDecisionEditor(item: SessionDecisionRecord, project: ProjectRecord): void {
  useKnowledgeEditorStore().knowledgeEditor = null;
  useKnowledgeEditorStore().knowledgeEditorProject = project;
  useKnowledgeEditorStore().knowledgeEditorCreating = true;
  useKnowledgeEditorStore().agentDecisionDraft = { decision: item, project, idempotencyKey: crypto.randomUUID() };
  useKnowledgeEditorStore().knowledgeEditorForm = {
    kind: "decision",
    title: "",
    body: item.text,
    tags: "",
    references: "",
    appliesTo: "",
    status: "active",
  };
  useKnowledgeEditorStore().knowledgeEditorError = "";
}

function closeKnowledgeEditor(): void {
  if (useKnowledgeEditorStore().knowledgeEditorSaving) return;
  useKnowledgeEditorStore().knowledgeEditor = null;
  useKnowledgeEditorStore().knowledgeEditorProject = null;
  useKnowledgeEditorStore().knowledgeEditorCreating = false;
  useKnowledgeEditorStore().agentDecisionDraft = null;
  useKnowledgeEditorStore().knowledgeEditorError = "";
  useKnowledgeEditorStore().forgetConflict();
}

/** Records the Knowledge of an Agent decision and links the two at once; refused, neither is stored. */
async function promoteDecision(draft: AgentDecisionDraft, form: KnowledgeEditorForm): Promise<void> {
  const editor = useKnowledgeEditorStore();
  const knowledge = { idempotencyKey: draft.idempotencyKey, ...knowledgeFormWords(form) };
  editor.knowledgeEditorError = refusedEntriesNotice(knowledge);
  if (editor.knowledgeEditorError) return;
  const answer = await useSessionDecisionsStore().reviewDecision({
    decisionId: draft.decision.id,
    projectRoot: draft.project.rootPath,
    reviewStatus: "promoted",
    knowledge,
    expectedStatus: draft.decision.reviewStatus,
  });
  if (answer.outcome !== "session_decision_reviewed") {
    editor.knowledgeEditorError = notPromoted(answer);
    // Told of the review it found, the person links the decision over it by pressing again.
    if (answer.outcome === "version_conflict") editor.agentDecisionDraft = { ...draft, decision: answer.decision };
    return;
  }
  if (answer.duplicate && !holdsContent(answer.recorded?.knowledge, knowledge)) {
    editor.knowledgeEditorError = t("knowledge.decisionKnowledgeDiffers");
    return;
  }
  const notice = answer.recorded && appliesToBreadthNotice(answer.recorded);
  if (notice) useToast().showToast(notice);
  useToast().showToast(t("knowledge.knowledgeCreatedAndLinkedTo"));
  editor.knowledgeEditorSaving = false;
  closeKnowledgeEditor();
}

function notPromoted(refused: Exclude<ReviewSessionDecisionResult, { outcome: "session_decision_reviewed" }>): string {
  switch (refused.outcome) {
    case "version_conflict":
      return t("knowledge.decisionReviewedSince", { status: decisionReviewLabels[refused.decision.reviewStatus] });
    case "decision_promoted":
      return decisionPromotedText(refused.decision);
    case "idempotency_conflict":
      return refused.cause ? refused.reason : t("knowledge.decisionKnowledgeDiffers");
    case "not_found":
      return t("knowledge.theSourceSessionNoLonger");
    default:
      return refused.reason ?? t("knowledge.couldNotCreateKnowledge");
  }
}

async function saveEdit(item: KnowledgeRecord, form: KnowledgeEditorForm): Promise<void> {
  const changes = changedValues(form, knowledgeFormOf(item));
  useKnowledgeEditorStore().knowledgeEditorError = refusedEntriesNotice(changes);
  if (useKnowledgeEditorStore().knowledgeEditorError) return;
  if (Object.keys(changes).length) {
    const saved = await patchKnowledge(item, changes, (latest) => {
      useKnowledgeEditorStore().knowledgeEditorNewer = latest;
    });
    if (!saved) return;
    useToast().showToast(
      changes.status === "archived"
        ? t("knowledge.knowledgeUpdatedAndArchived")
        : restoredMessage(t("knowledge.knowledgeUpdated"), saved),
    );
    const notice = appliesToBreadthNotice(saved);
    if (notice) useToast().showToast(notice);
  }
  useKnowledgeEditorStore().knowledgeEditorSaving = false;
  closeKnowledgeEditor();
}

async function saveKnowledge(): Promise<void> {
  const item = useKnowledgeEditorStore().knowledgeEditor;
  const creating = useKnowledgeEditorStore().knowledgeEditorCreating;
  const draft = useKnowledgeEditorStore().agentDecisionDraft;
  if (!item && !creating) return;
  const form = useKnowledgeEditorStore().knowledgeEditorForm;
  if (!form.title.trim() || !form.body.trim()) {
    useKnowledgeEditorStore().knowledgeEditorError = t("knowledge.titleAndBodyCannotBe");
    return;
  }
  useKnowledgeEditorStore().knowledgeEditorSaving = true;
  useKnowledgeEditorStore().knowledgeEditorError = "";
  try {
    if (creating && draft) await promoteDecision(draft, form);
    else if (item) await saveEdit(item, form);
  } catch (error) {
    useKnowledgeEditorStore().knowledgeEditorError = errorMessage(
      error,
      creating ? t("knowledge.couldNotCreateKnowledge") : t("knowledge.couldNotUpdateKnowledge"),
    );
  } finally {
    useKnowledgeEditorStore().knowledgeEditorSaving = false;
  }
}

async function setKnowledgeStatus(item: KnowledgeRecord, status: KnowledgeStatus): Promise<void> {
  const saved = await patchKnowledge(item, { status });
  if (!saved) return;
  useToast().showToast(
    status === "archived" ? t("knowledge.knowledgeArchived") : restoredMessage(t("knowledge.knowledgeRestored"), saved),
  );
}

function isConfirming(id: string): boolean {
  return useKnowledgeEditorStore().confirmingIds.includes(id);
}

/** False also when a report the person was not shown leaves the record waiting. */
async function confirmKnowledge(item: KnowledgeRecord): Promise<boolean> {
  if (isConfirming(item.id)) return false;
  const editor = useKnowledgeEditorStore();
  editor.confirmingIds = [...editor.confirmingIds, item.id];
  const seenContradictions = contradictionsShown(item.review);
  const saved = await patchKnowledge(item, { confirm: true, seenContradictions });
  editor.confirmingIds = editor.confirmingIds.filter((id) => id !== item.id);
  if (!saved) return false;
  const settled = !saved.knowledge.review;
  useToast().showToast(
    settled ? t("knowledge.confirmedThatThisKnowledgeStill") : t("knowledge.confirmedButStillReported"),
  );
  return settled;
}

async function setKnowledgeConvention(item: KnowledgeRecord, confirmed: boolean): Promise<void> {
  const { showToast } = useToast();
  const project = knowledgeProject(item);
  if (!project) {
    showToast(t("knowledge.knowledgeProjectNotFound"));
    return;
  }
  try {
    const result = await useKnowledgeStore().setKnowledgeConvention({
      knowledgeId: item.id,
      projectRoot: project.rootPath,
      confirmed,
      basedOn: knowledgeSeenOf(item),
      shownAt: item.updatedAt,
    });
    if (result.outcome === "knowledge_updated") {
      showToast(confirmed ? t("knowledge.conventionSetDone") : t("knowledge.conventionUnsetDone"));
    } else {
      const noReason = result.outcome === "rejected" || result.outcome === "not_found";
      showToast(noReason ? t("knowledge.couldNotUpdateConvention") : unwritten(result));
    }
  } catch (error) {
    showToast(errorMessage(error, t("knowledge.couldNotUpdateConvention")));
  }
}

function knowledgeAuditFields(entry: KnowledgeAuditRecord): string {
  const labels: Record<string, string> = {
    ...knowledgeFieldLabels(),
    lastConfirmedAt: t("knowledge.confirmedValid"),
    review: t("knowledge.reviewMarker"),
    supersedesId: t("knowledge.supersededKnowledge"),
    convention: t("knowledge.convention"),
  };
  if (entry.unreadable && entry.unreadable !== true && entry.unreadable.includes("changedFields")) {
    return t("unreadable.changedFields");
  }
  const fields = entry.changedFields.map((field) => ownEntry(labels, field, field));
  return fields.length ? fields.join(t("common.listSeparator")) : t("knowledge.statusSnapshot");
}

async function openKnowledgeSession(item: KnowledgeRecord): Promise<void> {
  await useSessionsStore().openSessionDetail(item.sessionId, { failureMessage: t("knowledge.couldNotLoadTheSource") });
}

async function openKnowledgeStaleSession(item: KnowledgeRecord): Promise<void> {
  await useSessionsStore().openSessionDetail(item.possiblyStale?.sessionId, {
    failureMessage: t("knowledge.couldNotLoadTheSession"),
  });
}

export function useKnowledgeActions() {
  const {
    knowledgeEditor,
    knowledgeEditorForm,
    knowledgeEditorSaving,
    knowledgeEditorError,
    knowledgeEditorProject,
    knowledgeEditorCreating,
    agentDecisionDraft,
    knowledgeEditorOpen,
  } = storeToRefs(useKnowledgeEditorStore());
  return {
    setKnowledgeStatus,
    openKnowledgeSession,
    knowledgeEditor,
    knowledgeEditorOpen,
    knowledgeEditorCreating,
    knowledgeEditorProject,
    agentDecisionDraft,
    knowledgeEditorForm,
    knowledgeEditorSaving,
    knowledgeEditorError,
    openKnowledgeEditor,
    openKnowledgeEditorById,
    openAgentDecisionEditor,
    closeKnowledgeEditor,
    saveKnowledge,
    confirmKnowledge,
    isConfirming,
    setKnowledgeConvention,
    openKnowledgeStaleSession,
    knowledgeAuditFields,
  };
}
