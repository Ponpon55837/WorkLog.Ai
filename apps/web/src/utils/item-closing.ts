import type { ClosingSession, ItemClosing, NextStepStatus } from "@work-intelligence/core";
import type { Tone } from "../components/ui/types";
import { t } from "../i18n";
import { formatCount } from "./format";
import { rowVerificationVisual, unreadableStatus } from "./status";

type ClosedItem = ItemClosing & Pick<NextStepStatus, "status">;

/** What a reader has to know of a closer beside its name. */
export interface ClosingMark {
  tone: Tone;
  label: string;
}

const DOUBT_SENTENCE = {
  no_event: "outstanding.closerUnrecorded",
  several: "outstanding.closerSeveral",
  closer_not_here: "outstanding.closerNotHere",
} as const;

const DOUBT_LABEL = { ...DOUBT_SENTENCE, several: "outstanding.closerUnclear" } as const;

const SENTENCE = {
  self_reported: "outstanding.closedBySelf",
  source_session: "outstanding.closedBySourceSession",
  migration: "outstanding.closedByMigration",
  unknown: "outstanding.closerUnrecorded",
} as const;

const LABEL = {
  ...SENTENCE,
  later_session: "outstanding.closedByLaterSession",
  cleanup_review: "outstanding.closedByCleanup",
  migration: "outstanding.closerUnrecorded",
} as const;

/** The later Session that closed the item, which a reader can open; its own Session is already in front of them. */
export function laterCloser(item: ClosedItem): ClosingSession | undefined {
  return item.closedBy === "later_session" ? item.closedBySession : undefined;
}

function reviewSentence(item: ClosedItem): string {
  if (item.closedByReview?.acknowledged) return t("outstanding.closedByCleanupLimitation");
  const count = item.closedByReview?.evidenceCount ?? 0;
  return count > 0
    ? t("outstanding.closedByCleanupEvidence", { count: formatCount(count) })
    : t("outstanding.closedByCleanup");
}

function sessionSentence(item: ClosedItem): string {
  const title = laterCloser(item)?.title;
  if (!title) return t("outstanding.closerUnrecorded");
  return item.status === "not_needed"
    ? t("outstanding.replacedBySession", { title })
    : t("outstanding.closedBySession", { title });
}

const handSentence = (item: ClosedItem): string =>
  item.status === "not_needed" ? t("outstanding.closedByHandNotNeeded") : t("outstanding.closedByHand");

/** Who closed the item, in one sentence; nothing for an item that is not closed. */
export function closingSentence(item: ClosedItem): string | undefined {
  const { closedBy, closingDoubt } = item;
  if (!closedBy) return undefined;
  if (closingDoubt && closingDoubt !== "voided") return t(DOUBT_SENTENCE[closingDoubt]);
  if (closedBy === "later_session") return sessionSentence(item);
  if (closedBy === "user") return handSentence(item);
  return closedBy === "cleanup_review" ? reviewSentence(item) : t(SENTENCE[closedBy]);
}

/** Voided closers and checks that did not all pass, as they are now. */
export function closingMarks(item: ClosedItem): ClosingMark[] {
  const marks: ClosingMark[] = [];
  if (item.closingDoubt === "voided") {
    const label = item.closedBy === "cleanup_review" ? "outstanding.evidenceGone" : "outstanding.closerVoided";
    marks.push({ tone: "attention", label: t(label) });
  }
  const closer = item.closedBySession;
  const verification = closer?.verification;
  if (verification === "failed") marks.push({ tone: "danger", label: t("outstanding.closerFailed") });
  else if (verification && verification !== "passed") {
    const status = rowVerificationVisual({ verificationStatus: verification, unreadable: closer.unreadable }).label;
    marks.push({ tone: "neutral", label: t("outstanding.closerVerification", { status }) });
  }
  return marks;
}

/** The one label a list row has room for: what is wrong with the closer, else who it was. */
export function closingLabel(item: ClosedItem): ClosingMark | undefined {
  const { closedBy, closingDoubt } = item;
  if (!closedBy) return undefined;
  if (closingDoubt === "voided") {
    const label = closedBy === "cleanup_review" ? "outstanding.evidenceGone" : "outstanding.closedByVoided";
    return { tone: "attention", label: t(label) };
  }
  if (closingDoubt) return { tone: "neutral", label: t(DOUBT_LABEL[closingDoubt]) };
  if (item.closedBySession?.verification === "failed")
    return { tone: "danger", label: t("outstanding.closedByFailed") };
  if (item.closedBySession?.unreadable?.includes("verification"))
    return { tone: "neutral", label: t("outstanding.closerVerification", { status: unreadableStatus.label }) };
  return { tone: "neutral", label: closedBy === "user" ? handSentence(item) : t(LABEL[closedBy]) };
}

/** The sentence with its marks, for text that has no labels. */
export function closingText(item: ClosedItem): string | undefined {
  return closingMarks(item).reduce<string | undefined>(
    (sentence, { label }) => (sentence ? t("outstanding.closingWithMark", { sentence, mark: label }) : label),
    closingSentence(item),
  );
}
