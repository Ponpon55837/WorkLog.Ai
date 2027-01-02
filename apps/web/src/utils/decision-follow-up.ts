import type { DecisionFollowUp, DecisionFollowUpPart, SessionDecisionRecord } from "@work-intelligence/core";
import { t } from "../i18n";
import { decisionFollowUpVisual, decisionSaidDoneVisual, type StatusVisual } from "./status";

/** What became of a decision, for a label and the words beside it. */
export interface DecisionStanding {
  visual: StatusVisual;
  /** What is left, what the answer rests on, or why nobody can tell; empty where the state says it all. */
  note: string;
}

type Decision = Pick<SessionDecisionRecord, "origin" | "sessionId" | "followUp">;

/** What is said about the work a decision rests on: alone, and before a note. */
const BASIS_KEYS = {
  verification_failed: ["followUp.basisFailed", "followUp.basisFailedThen"],
  unreadable: ["followUp.basisUnreadable", "followUp.basisUnreadableThen"],
} as const satisfies Record<NonNullable<DecisionFollowUp["sourceState"]>, readonly [string, string]>;

/** Why a part cannot be told; a voided or deleted Session may have no name left to give. */
function unknownNote(part: DecisionFollowUpPart | undefined): string {
  const title = part?.closedBySession?.title;
  switch (part?.reason) {
    case "unsaid":
      return t("followUp.why.unsaid");
    case "unreadable":
      return t("unreadable.decisionLeft");
    case "missing":
      return t("followUp.why.missing");
    case "dropped":
      return t("followUp.why.dropped");
    case "replaced":
      return title ? t("followUp.why.replaced", { title }) : t("followUp.why.replacedUnnamed");
    case "voided":
      return title ? t("followUp.why.voided", { title }) : t("followUp.why.voidedUnnamed");
    default:
      return t("followUp.why.unread");
  }
}

/** Names the work that did the last place only where one did: the parts do not say which of several came last. */
function doneNote(followUp: DecisionFollowUp, ownSessionId: string): string {
  if (followUp.selfReported) return t("followUp.saidNote");
  const done = followUp.parts.filter(({ state }) => state === "done");
  const later = new Map(
    done.flatMap(({ closedBySession: closer }) => (closer && closer.id !== ownSessionId ? [[closer.id, closer]] : [])),
  );
  const [only] = later.values();
  return later.size === 1 && only?.title && done.every(({ closedBySession }) => closedBySession)
    ? t("followUp.closedBy", { title: only.title })
    : t("followUp.closedEach");
}

function noteOf(followUp: DecisionFollowUp, ownSessionId: string): string {
  const { state, parts } = followUp;
  if (state === "open") {
    const left = parts.filter((part) => part.state === "open");
    return t("followUp.left", { count: left.length, text: left[0]?.text ?? "" });
  }
  if (state === "unknown") return unknownNote(parts.find((part) => part.state === "unknown"));
  if (state === "rule") return t("followUp.ruleNote");
  return state === "done" ? doneNote(followUp, ownSessionId) : "";
}

/**
 * Where a decision the user made stands, in the words every page and the copied Markdown use; nothing for one an Agent
 * made. The server works the state out: one it did not send, or that this page does not know, cannot be told.
 */
export function decisionStanding({ origin, sessionId, followUp }: Decision): DecisionStanding | undefined {
  if (origin !== "user_requested") return undefined;
  if (!followUp || !Object.hasOwn(decisionFollowUpVisual, followUp.state)) {
    return { visual: decisionFollowUpVisual.unknown, note: t("followUp.why.unread") };
  }
  const visual = followUp.selfReported ? decisionSaidDoneVisual : decisionFollowUpVisual[followUp.state];
  const note = noteOf(followUp, sessionId);
  if (!followUp.sourceState) return { visual, note };
  const [alone, withNote] = BASIS_KEYS[followUp.sourceState];
  // First, because a list cuts the end of its one line, and the names in a note can be of any length.
  return { visual, note: note ? t(withNote, { note }) : t(alone) };
}
