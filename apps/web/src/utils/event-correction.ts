import type { SessionCheckout } from "@work-intelligence/core";
import { t } from "../i18n";
import { formatDate } from "./format";
import { sessionGitSource } from "./session-git";

/** What an event says a value was before it was corrected, and what it became. */
export interface EventCorrection {
  previous: string;
  next: string;
  /** Why the earlier one was voided. */
  reason?: string;
}

type Details = Record<string, unknown>;

const SHORT_COMMIT = 7;

function isDetails(value: unknown): value is Details {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function timeText(value: unknown): string | undefined {
  if (value === null) return t("common.unknown");
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? formatDate(value) : undefined;
}

function gitText({ branch, commitSha }: Details): string {
  const known = [branch, typeof commitSha === "string" ? commitSha.slice(0, SHORT_COMMIT) : ""];
  return known.filter((part) => typeof part === "string" && part).join(" · ") || t("common.unknown");
}

function gitCorrection({ previous: before, claimed, observed }: Details): EventCorrection | undefined {
  if (!isDetails(before)) return undefined;
  const after = claimed ?? observed ?? {};
  if (!isDetails(after)) return undefined;
  const previous = gitText(before);
  const next = gitText(after);
  if (previous !== next || !claimed) return { previous, next };
  // The same commit and branch: what changed is how they are known.
  const checkout = before.checkout as SessionCheckout | undefined;
  return {
    previous: `${previous}\n${sessionGitSource({ checkout })}`,
    next: `${next}\n${sessionGitSource({})}`,
  };
}

/** The correction an event's details hold; undefined for any other event, and when either side is missing. */
export function eventCorrection(details: Details | undefined): EventCorrection | undefined {
  if (!details) return undefined;
  switch (details.field) {
    case "git":
      return gitCorrection(details);
    case "startedAt":
    case "completedAt": {
      const previous = timeText(details.previous);
      const next = timeText(details.next);
      return previous && next ? { previous, next } : undefined;
    }
    case "title":
    case "evidence.summary": {
      const { previous, next, voidReason } = details;
      if (typeof previous !== "string" || typeof next !== "string") return undefined;
      return { previous, next, ...(typeof voidReason === "string" && voidReason ? { reason: voidReason } : {}) };
    }
    default:
      return undefined;
  }
}
