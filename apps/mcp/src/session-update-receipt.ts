import type { WorkIntelligenceStore } from "@work-intelligence/storage";
import { compactChangeStatusFollowUp } from "./change-status-follow-up.js";
import { ID_RULE } from "./agent-form.js";
import { IN_PROGRESS_HINT } from "./finalize-receipt.js";
import {
  NOT_FOUND,
  REDACTIONS,
  SERVER,
  SESSION,
  SKIPPED,
  answerBounds,
  notFoundReceipt,
  putRedactions,
  putServer,
  putSession,
  skippedReceipt,
  type ReceiptSurroundings,
} from "./receipt-blocks.js";
import { BOOL, COUNT, Receipt, TRUE, count, oneOf, type Shape } from "./receipt-shape.js";

type MetadataResult = ReturnType<WorkIntelligenceStore["updateSessionMetadata"]>;
type SummaryResult = ReturnType<WorkIntelligenceStore["updateSessionSummary"]>;
type TitleResult = ReturnType<WorkIntelligenceStore["updateSessionTitle"]>;
type WorkSummaryResult = ReturnType<WorkIntelligenceStore["updateSessionWorkSummary"]>;
type VoidResult = ReturnType<WorkIntelligenceStore["setSessionVoid"]>;
type LinkResult = ReturnType<WorkIntelligenceStore["linkSessions"]>;
type WorkSessionRecord = Extract<MetadataResult, { outcome: "updated" }>["session"];
type WorkSummarySections = NonNullable<WorkSessionRecord["workSummary"]>;
type WorkSummarySectionName = keyof WorkSummarySections;

/** What `work_link_sessions` wrote, with the Session as it reads right after the write. */
export type LinkedSessionResult =
  | (Extract<LinkResult, { outcome: "session_link_updated" }> & { session: WorkSessionRecord | undefined })
  | Exclude<LinkResult, { outcome: "session_link_updated" }>;

type SubmittedSection = ReadonlyArray<string | { text: string }>;

interface MetadataReceiptRequest {
  changedFiles?: readonly string[];
  changedFileChanges?: readonly unknown[];
}

interface LinkRequest {
  sessionId: string;
  relatedSessionId: string;
}

interface SummaryReceiptRequest {
  summary: string;
}

interface TitleReceiptRequest {
  title: string;
}

interface WorkSummaryReceiptRequest {
  workSummary: Partial<Record<WorkSummarySectionName, SubmittedSection>>;
}

export interface SessionUpdateReceiptSession {
  id: string;
  executionStatus?: WorkSessionRecord["executionStatus"];
  startedAt?: string;
  completedAt: string;
  updatedAt: string;
  writeRevision?: string;
  verificationStatus?: NonNullable<WorkSessionRecord["verification"]>["status"];
  changedFilesCount: number;
  voided?: WorkSessionRecord["voided"];
}

function inProgressVerification(session: WorkSessionRecord): boolean {
  return session.verification?.status === "in_progress";
}

function inProgressHint(session: WorkSessionRecord): { hint: string } | object {
  return inProgressVerification(session) ? { hint: IN_PROGRESS_HINT } : {};
}

function receiptSession(session: WorkSessionRecord): SessionUpdateReceiptSession {
  return {
    id: session.id,
    ...(inProgressVerification(session) ? {} : { executionStatus: session.executionStatus }),
    ...(session.startedAt ? { startedAt: session.startedAt } : {}),
    completedAt: session.completedAt,
    updatedAt: session.updatedAt,
    // What the next private selection of this Session is made against.
    ...(session.writeRevision ? { writeRevision: session.writeRevision } : {}),
    ...(session.verification ? { verificationStatus: session.verification.status } : {}),
    changedFilesCount: session.changedFiles.length,
    ...(session.voided ? { voided: session.voided } : {}),
  };
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function redactionsIfAny<T extends { redactions?: { total: number }; privateTagWarnings?: unknown }>(
  result: T,
): Pick<T, "redactions" | "privateTagWarnings"> | object {
  return {
    ...(result.redactions && result.redactions.total > 0 ? { redactions: result.redactions } : {}),
    ...(result.privateTagWarnings ? { privateTagWarnings: result.privateTagWarnings } : {}),
  };
}

export function toSessionMetadataReceipt(input: MetadataReceiptRequest, result: MetadataResult): unknown {
  if (result.outcome !== "updated") return result;
  const { session, redactions: _redactions, outcome, changedFileChangesFollowUp, ...warnings } = result;
  return {
    outcome,
    session: receiptSession(session),
    ...inProgressHint(session),
    ...(input.changedFiles === undefined || sameList(input.changedFiles, session.changedFiles)
      ? {}
      : { changedFiles: session.changedFiles }),
    ...redactionsIfAny(result),
    ...(changedFileChangesFollowUp
      ? { changedFileChangesFollowUp: compactChangeStatusFollowUp(changedFileChangesFollowUp, input, false) }
      : {}),
    ...warnings,
  };
}

export function toSessionSummaryReceipt(input: SummaryReceiptRequest, result: SummaryResult): unknown {
  if (result.outcome !== "summary_updated") return result;
  // One meaning, first answer and replay alike: `summary` is the text sent as the operation masks it on its own, and
  // is present only when that differs from the text sent. Masking is a function of the request, so a replay computes
  // it again; what the field holds now (later writes included) is read from the Session, not from this receipt.
  const masked = result.maskedRequest === input.summary ? undefined : result.maskedRequest;
  return {
    outcome: result.outcome,
    duplicate: result.duplicate,
    mode: result.mode,
    session: receiptSession(result.session),
    ...inProgressHint(result.session),
    ...(masked === undefined ? {} : { summary: masked }),
    ...redactionsIfAny(result),
  };
}

export function toSessionTitleReceipt(input: TitleReceiptRequest, result: TitleResult): unknown {
  if (result.outcome !== "title_updated") return result;
  return {
    outcome: result.outcome,
    duplicate: result.duplicate,
    previousTitle: result.previousTitle,
    session: receiptSession(result.session),
    ...inProgressHint(result.session),
    ...(result.session.title === input.title ? {} : { title: result.session.title }),
    ...redactionsIfAny(result),
  };
}

export function toSessionWorkSummaryReceipt(input: WorkSummaryReceiptRequest, result: WorkSummaryResult): unknown {
  if (result.outcome !== "work_summary_updated") return result;
  // As for a summary: the sections sent, as masked on their own, where they differ from what was sent.
  const differing = Object.entries(input.workSummary).filter(([name, submitted]) => {
    const masked = result.maskedRequest[name as WorkSummarySectionName] ?? [];
    const sent = (submitted ?? []).map((item) => (typeof item === "string" ? item : item.text));
    return !sameList(sent, masked);
  });
  return {
    outcome: result.outcome,
    duplicate: result.duplicate,
    mode: result.mode,
    session: receiptSession(result.session),
    ...inProgressHint(result.session),
    ...(differing.length > 0
      ? {
          workSummary: Object.fromEntries(
            differing.map(([name]) => [name, result.maskedRequest[name as WorkSummarySectionName] ?? []]),
          ),
        }
      : {}),
    ...(result.outstandingItems ? { outstandingItems: result.outstandingItems } : {}),
    ...(result.nextStepsWarnings ? { nextStepsWarnings: result.nextStepsWarnings } : {}),
    ...redactionsIfAny(result),
  };
}

const VOID_SHAPES = {
  session_void_updated: {
    outcome: oneOf("session_void_updated"),
    duplicate: BOOL,
    session: SESSION,
    redactions: REDACTIONS,
    server: SERVER,
  },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<VoidResult["outcome"], Shape>;

/** The Session's void state now (`session.voidedAt`); the reason and the record are read with work_get_session. */
export function toSessionVoidReceipt(result: VoidResult, around: ReceiptSurroundings): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  const receipt = new Receipt(VOID_SHAPES.session_void_updated);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putSession(receipt, result.session);
  putRedactions(receipt, result.redactions);
  putServer(receipt, around.server);
  return receipt.value;
}

const LINK_SHAPES = {
  session_link_updated: {
    outcome: oneOf("session_link_updated"),
    duplicate: BOOL,
    session: SESSION,
    links: COUNT,
    linksPartial: TRUE,
    server: SERVER,
  },
  invalid_link: {
    outcome: oneOf("invalid_link"),
    code: oneOf("same_session", "related_not_found", "related_not_tracked"),
    idRule: oneOf(ID_RULE),
    server: SERVER,
  },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<LinkResult["outcome"], Shape>;

/** The store names the cause of a refused link in a sentence only; the tests hold this to the sentences it writes. */
function invalidLinkCode(input: LinkRequest, reason: string) {
  if (input.sessionId === input.relatedSessionId) return "same_session";
  return reason.includes("not tracked") ? "related_not_tracked" : "related_not_found";
}

/** The Session and how many links it has; the links themselves are read with work_get_session. */
export function toSessionLinkReceipt(
  input: LinkRequest,
  result: LinkedSessionResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "invalid_link") {
    const receipt = new Receipt(LINK_SHAPES.invalid_link);
    const code = invalidLinkCode(input, result.reason);
    receipt.put("outcome", result.outcome);
    receipt.put("code", code);
    if (code === "related_not_found") receipt.put("idRule", ID_RULE);
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(LINK_SHAPES.session_link_updated);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  if (result.session) putSession(receipt, result.session);
  // The store reads one page of links; a Session with more has at least this many.
  receipt.put("links", count(result.links.items.length));
  if (result.links.completeness.state !== "complete") receipt.put("linksPartial", true);
  putServer(receipt, around.server);
  return receipt.value;
}

/**
 * The widest answer of each outcome in either channel: the largest is within AGENT_ANSWER_CHARACTERS.
 *
 * @internal test-only
 */
export const SESSION_RECEIPT_BOUNDS = {
  work_void_session: answerBounds(VOID_SHAPES),
  work_link_sessions: answerBounds(LINK_SHAPES),
};
