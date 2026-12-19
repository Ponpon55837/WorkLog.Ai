import type { WorkIntelligenceStore } from "@work-intelligence/storage";
import { compactChangeStatusFollowUp } from "./change-status-follow-up.js";
import { IN_PROGRESS_HINT } from "./finalize-receipt.js";

type MetadataResult = ReturnType<WorkIntelligenceStore["updateSessionMetadata"]>;
type SummaryResult = ReturnType<WorkIntelligenceStore["updateSessionSummary"]>;
type TitleResult = ReturnType<WorkIntelligenceStore["updateSessionTitle"]>;
type WorkSummaryResult = ReturnType<WorkIntelligenceStore["updateSessionWorkSummary"]>;
type WorkSessionRecord = Extract<MetadataResult, { outcome: "updated" }>["session"];
type WorkSummarySections = NonNullable<WorkSessionRecord["workSummary"]>;
type WorkSummarySectionName = keyof WorkSummarySections;

type SubmittedSection = ReadonlyArray<string | { text: string }>;

interface MetadataReceiptRequest {
  changedFiles?: readonly string[];
  changedFileChanges?: readonly unknown[];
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
