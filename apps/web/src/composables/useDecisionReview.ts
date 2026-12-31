import { ref } from "vue";
import type { SessionDecisionReviewStatus } from "@work-intelligence/core";
import { useProjectsStore } from "../stores/projects";
import { useSessionDecisionsStore } from "../stores/session-decisions";
import { errorMessage } from "../utils/format";
import { decisionPromotedText } from "../utils/labels";
import { confirmAction } from "./useConfirm";
import { useToast } from "./useToast";
import { t } from "../i18n";

/** `reviewStatus` is the review the screen shows. */
type DecisionTarget = { id: string; projectId?: string; reviewStatus: SessionDecisionReviewStatus };
type DecisionVerdict = "confirmed" | "rejected";
type StillPending = (id: string) => boolean;

/**
 * Confirms or rejects Agent-autonomous decisions and reports each outcome with a toast.
 * A human review cannot be reset to pending, so a reject asks first and no toast offers an undo.
 */
export function useDecisionReview() {
  const decisionStore = useSessionDecisionsStore();
  const projectsStore = useProjectsStore();
  const { showToast } = useToast();
  const reviewingIds = ref<string[]>([]);

  function rootFor(decision: DecisionTarget, projectRoot?: string): string | undefined {
    return projectRoot ?? projectsStore.projects.find((project) => project.id === decision.projectId)?.rootPath;
  }

  function confirmReject(count: number): Promise<boolean> {
    return confirmAction({
      title: t("knowledge.rejectDecisionsTitle", { count }),
      message: t("knowledge.rejectDecisionsMessage", { count }),
      confirmLabel: t("knowledge.overturnDecision"),
      danger: true,
    });
  }

  /** Resolves true when the decision was applied. `stillPending` is checked after a reject was confirmed. */
  async function review(
    decision: DecisionTarget,
    reviewStatus: DecisionVerdict,
    projectRoot?: string,
    stillPending?: StillPending,
  ): Promise<boolean> {
    const root = rootFor(decision, projectRoot);
    if (!root) {
      showToast(t("knowledge.couldNotFindTheTracked"), "danger");
      return false;
    }
    if (reviewingIds.value.includes(decision.id)) return false;
    if (reviewStatus === "rejected" && !(await confirmReject(1))) return false;
    if (stillPending && !stillPending(decision.id)) {
      showToast(t("knowledge.decisionNoLongerPending"));
      return false;
    }
    reviewingIds.value = [...reviewingIds.value, decision.id];
    try {
      const result = await decisionStore.reviewDecision({
        decisionId: decision.id,
        projectRoot: root,
        reviewStatus,
        expectedStatus: decision.reviewStatus,
      });
      if (result.outcome === "session_decision_reviewed") {
        showToast(
          reviewStatus === "confirmed"
            ? t("knowledge.agentAutonomousDecisionConfirmed")
            : t("knowledge.agentAutonomousDecisionRejected"),
        );
        return true;
      }
      if (result.outcome === "version_conflict") {
        showToast(t("knowledge.decisionNoLongerPending"));
        return false;
      }
      if (result.outcome === "decision_promoted") {
        showToast(decisionPromotedText(result.decision), "danger");
        return false;
      }
      showToast(
        result.outcome === "skipped"
          ? (result.reason ?? t("common.trackingIsNotEnabledFor"))
          : t("knowledge.decisionNotFound"),
        "danger",
      );
      return false;
    } catch {
      showToast(t("knowledge.couldNotUpdateTheDecision"), "danger");
      return false;
    } finally {
      reviewingIds.value = reviewingIds.value.filter((id) => id !== decision.id);
    }
  }

  /**
   * Resolves the ids that are done with, applied or skipped (no longer pending, or no tracked project to review in);
   * the rest stay for a retry. What changed while a reject question was open is checked against the list through
   * `stillPending`; the API refuses one the list does not know of yet.
   */
  async function reviewMany(
    decisions: DecisionTarget[],
    reviewStatus: DecisionVerdict,
    stillPending?: StillPending,
  ): Promise<string[]> {
    if (decisions.length === 0) return [];
    if (reviewStatus === "rejected" && !(await confirmReject(decisions.length))) return [];
    const skippedIds: string[] = [];
    const inputs = decisions.flatMap((decision) => {
      const projectRoot = rootFor(decision);
      if (!projectRoot || (stillPending && !stillPending(decision.id))) {
        skippedIds.push(decision.id);
        return [];
      }
      return [{ decisionId: decision.id, projectRoot, reviewStatus, expectedStatus: decision.reviewStatus }];
    });
    reviewingIds.value = [...reviewingIds.value, ...inputs.map((input) => input.decisionId)];
    try {
      const result = await decisionStore.reviewDecisions(inputs);
      const reviewed = result.reviewedIds.length;
      const skipped = skippedIds.length + result.skippedIds.length;
      if (result.failure) {
        const reason = errorMessage(result.failure, t("knowledge.couldNotUpdateTheDecision"));
        showToast(t("knowledge.decisionsPartiallyReviewed", { reviewed, total: decisions.length, reason }), "danger");
      } else if (skipped > 0) {
        showToast(t("knowledge.decisionsReviewedAndSkipped", { reviewed, skipped }));
      } else {
        showToast(
          reviewStatus === "confirmed"
            ? t("knowledge.decisionsConfirmed", { count: reviewed })
            : t("knowledge.decisionsRejected", { count: reviewed }),
          "success",
        );
      }
      return [...result.reviewedIds, ...result.skippedIds, ...skippedIds];
    } finally {
      const done = new Set(inputs.map((input) => input.decisionId));
      reviewingIds.value = reviewingIds.value.filter((id) => !done.has(id));
    }
  }

  function isReviewing(id: string): boolean {
    return reviewingIds.value.includes(id);
  }

  return { isReviewing, review, reviewMany };
}
