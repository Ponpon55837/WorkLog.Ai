import {
  KNOWLEDGE_CONVENTION_LIMIT,
  type AgentReviewedKnowledge,
  type AgentReviewItemKind,
  type AgentReviewUnchecked,
  type OverturnAgentReviewResult,
} from "@work-intelligence/core";
import { ApiError } from "../api/client";
import { useAgentReviewStore } from "../stores/agent-review";
import { errorMessage } from "../utils/format";
import { confirmAction } from "./useConfirm";
import { useToast } from "./useToast";
import { t, type MessageKey } from "../i18n";

type OverturnedResult = Extract<OverturnAgentReviewResult, { outcome: "agent_review_overturned" }>;
type KnowledgeVerdict = AgentReviewedKnowledge["verdict"];
type ConventionPutBack = NonNullable<NonNullable<OverturnedResult["reviewedKnowledge"]>["convention"]>;

const OVERTURN_KNOWLEDGE_MESSAGES: Record<KnowledgeVerdict, MessageKey> = {
  confirm: "knowledge.overturnKnowledgeConfirmMessage",
  archive: "knowledge.overturnKnowledgeArchiveMessage",
  supersede: "knowledge.overturnKnowledgeSupersedeMessage",
};

const CONVENTION_MESSAGES = {
  restored: "knowledge.overturnedConventionRestored",
  convention_limit_reached: "knowledge.overturnedConventionLimit",
  needs_review: "knowledge.overturnedConventionNeedsReview",
  text_changed: "knowledge.overturnedConventionChanged",
  not_active: "knowledge.overturnedConventionChanged",
} as const satisfies Record<ConventionPutBack, MessageKey>;

function overturnConfirmMessage(itemKind: AgentReviewItemKind, verdict: KnowledgeVerdict | undefined): string {
  if (itemKind === "decision") return t("knowledge.overturnDecisionMessage");
  if (itemKind === "candidate") return t("knowledge.overturnCandidateMessage");
  return t(OVERTURN_KNOWLEDGE_MESSAGES[verdict ?? "confirm"]);
}

function undoneMessage(result: OverturnedResult): string {
  // The Agent's earlier verdict on this Knowledge stands again and is listed in its place.
  if (result.standing) return t("knowledge.overturnedEarlierVerdictStands");
  const reviewed = result.reviewedKnowledge;
  if (reviewed) {
    if (reviewed.action === "confirmation_withdrawn") return t("knowledge.overturnedKnowledgeConfirmationWithdrawn");
    if (reviewed.action === "unchanged") return t("knowledge.overturnedKnowledgeReviewedUnchanged");
    return result.knowledge?.action === "archived"
      ? t("knowledge.overturnedKnowledgeRestoredReplacementArchived")
      : t("knowledge.overturnedKnowledgeRestored");
  }
  const action = result.knowledge?.action;
  if (action === "archived") return t("knowledge.overturnedKnowledgeArchived");
  if (action === "unchanged") return t("knowledge.overturnedKnowledgeUnchanged");
  if (action === "missing") return t("knowledge.overturnedKnowledgeMissing");
  return t("knowledge.overturned");
}

function overturnedMessage(result: OverturnedResult): string {
  const message = undoneMessage(result);
  const convention = result.reviewedKnowledge?.convention;
  return convention ? t(CONVENTION_MESSAGES[convention], { message, limit: KNOWLEDGE_CONVENTION_LIMIT }) : message;
}

const UNCHECKED_MESSAGES = {
  behind: "knowledge.agentReviewUncheckedNotReady",
  rebuilding: "knowledge.agentReviewUncheckedNotReady",
  newer_version: "knowledge.agentReviewUncheckedNewerVersion",
  skipped: "knowledge.agentReviewUncheckedSkipped",
} as const satisfies Record<AgentReviewUnchecked["completeness"]["reason"], string>;

/** `unchecked.reason` is written for the Agent and is not shown. */
function uncheckedMessage({ completeness }: AgentReviewUnchecked): string {
  return t(UNCHECKED_MESSAGES[completeness.reason]);
}

/** Conflicts that reload the list, each with what it tells the person. */
const RELOAD_MESSAGES: Record<string, MessageKey> = {
  decision_changed: "knowledge.overturnRecordChanged",
  knowledge_changed: "knowledge.overturnRecordChanged",
  created_knowledge_kept: "knowledge.overturnCreatedKept",
};

function conflictReason(error: ApiError): string {
  const details = error.details as { reason?: unknown } | undefined;
  return typeof details?.reason === "string" ? details.reason : "";
}

export function useAgentReviewActions() {
  const store = useAgentReviewStore();
  const { showToast } = useToast();

  async function requestReview(projectId: string): Promise<void> {
    try {
      const result = await store.createRequest(projectId);
      if (result.outcome === "agent_review_request") {
        showToast(result.duplicate ? t("knowledge.agentReviewAlreadyOpen") : t("knowledge.agentReviewRequested"));
        if (result.unchecked) showToast(uncheckedMessage(result.unchecked));
      } else if (result.outcome === "agent_review_unchecked") {
        // Not "nothing to review": what later work put in doubt could not be told in full.
        showToast(uncheckedMessage(result.unchecked));
      } else if (result.outcome === "agent_review_not_needed" || result.outcome === "skipped") {
        showToast(result.reason ?? t("common.trackingIsNotEnabledFor"));
      } else {
        showToast(t("knowledge.agentReviewCouldNotRequest"), "danger");
      }
    } catch (error) {
      showToast(errorMessage(error, t("knowledge.agentReviewCouldNotRequest")), "danger");
    }
  }

  async function cancelRequest(requestId: string): Promise<void> {
    const confirmed = await confirmAction({
      title: t("knowledge.agentReviewCancelTitle"),
      message: t("knowledge.agentReviewCancelMessage"),
      confirmLabel: t("knowledge.agentReviewCancelConfirm"),
      cancelLabel: t("knowledge.agentReviewKeepRequest"),
    });
    if (!confirmed) return;
    try {
      const result = await store.cancelRequest(requestId);
      if (result.outcome === "agent_review_request_cancelled") showToast(t("knowledge.agentReviewCancelled"));
      else showToast(t("knowledge.agentReviewCouldNotCancel"), "danger");
    } catch (error) {
      showToast(errorMessage(error, t("knowledge.agentReviewCouldNotCancel")), "danger");
    }
  }

  /**
   * Reverses the verdict the person sees: `expected` names it (its request, where the list names one) and, for Knowledge, the record revision
   * listed with it. If either changed since the list was read, nothing is written and the list reloads.
   */
  async function overturn(
    itemKind: AgentReviewItemKind,
    itemId: string,
    projectRoot: string | undefined,
    expected: { requestId: string | undefined; knowledgeRevision?: string },
    knowledgeVerdict?: KnowledgeVerdict,
  ): Promise<void> {
    if (!projectRoot) {
      showToast(t("knowledge.couldNotFindTheTracked"), "danger");
      return;
    }
    const confirmed = await confirmAction({
      title: t("knowledge.overturnTitle"),
      message: overturnConfirmMessage(itemKind, knowledgeVerdict),
      confirmLabel: t("knowledge.overturn"),
      danger: true,
    });
    if (!confirmed) return;
    try {
      const result = await store.overturn({
        projectRoot,
        itemKind,
        itemId,
        ...(expected.requestId !== undefined ? { expectedRequestId: expected.requestId } : {}),
        ...(expected.knowledgeRevision !== undefined ? { expectedKnowledgeRevision: expected.knowledgeRevision } : {}),
      });
      if (result.outcome === "agent_review_overturned") {
        showToast(overturnedMessage(result));
      } else {
        showToast(result.outcome === "skipped" ? result.reason : t("knowledge.overturnNotFound"), "danger");
      }
    } catch (error) {
      const reload =
        error instanceof ApiError && error.code === "conflict" ? RELOAD_MESSAGES[conflictReason(error)] : undefined;
      if (reload) {
        await store.refreshAfterOverturn();
        showToast(t(reload), "danger");
        return;
      }
      showToast(
        error instanceof ApiError && error.code === "conflict"
          ? t("knowledge.overturnNotAgentReviewed")
          : errorMessage(error, t("knowledge.couldNotOverturn")),
        "danger",
      );
    }
  }

  return { requestReview, cancelRequest, overturn };
}
