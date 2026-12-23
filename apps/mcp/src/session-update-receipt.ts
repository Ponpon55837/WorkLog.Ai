import type { WorkIntelligenceStore } from "@work-intelligence/storage";
import { ID_RULE } from "./agent-form.js";
import {
  COMMIT_ACTION,
  GIT_OMITTED_CODES,
  IN_PROGRESS_HINT,
  NEXT_STEP_CATEGORIES,
  PRIVATE_SELECTION_REASONS,
  positionsOf,
} from "./finalize-receipt.js";
import {
  NOT_FOUND,
  PRIVATE_TAGS,
  REDACTIONS,
  REVISION,
  SERVER,
  SESSION,
  SKIPPED,
  answerBounds,
  notFoundReceipt,
  putPrivateTags,
  putRedactions,
  putServer,
  putSession,
  skippedReceipt,
  type ReceiptSurroundings,
} from "./receipt-blocks.js";
import {
  BOOL,
  COUNT,
  DISPLAY_TEXT,
  Receipt,
  TRUE,
  UNKNOWN_CODE,
  count,
  displayText,
  groupBy,
  groupsOf,
  oneOf,
  subsetOf,
  within,
  type Leaf,
  type Shape,
} from "./receipt-shape.js";

type MetadataResult = ReturnType<WorkIntelligenceStore["updateSessionMetadata"]>;
type SummaryResult = ReturnType<WorkIntelligenceStore["updateSessionSummary"]>;
type TitleResult = ReturnType<WorkIntelligenceStore["updateSessionTitle"]>;
type WorkSummaryResult = ReturnType<WorkIntelligenceStore["updateSessionWorkSummary"]>;
type VoidResult = ReturnType<WorkIntelligenceStore["setSessionVoid"]>;
type LinkResult = ReturnType<WorkIntelligenceStore["linkSessions"]>;
type WorkSessionRecord = Extract<MetadataResult, { outcome: "updated" }>["session"];
type WorkSummarySectionName = keyof NonNullable<WorkSessionRecord["workSummary"]>;

/** What `work_link_sessions` wrote, with the Session as it reads right after the write. */
export type LinkedSessionResult =
  | (Extract<LinkResult, { outcome: "session_link_updated" }> & { session: WorkSessionRecord | undefined })
  | Exclude<LinkResult, { outcome: "session_link_updated" }>;

type SubmittedSection = ReadonlyArray<string | { text: string }>;

interface MetadataRequest {
  changedFiles?: readonly string[];
  startedAt?: string;
  completedAt?: string;
  completedAtNow?: true;
  appliedKnowledgeIds?: readonly string[];
  contradictedKnowledgeIds?: readonly string[];
}

interface SummaryRequest {
  summary: string;
}

interface TitleRequest {
  title: string;
}

interface WorkSummaryRequest {
  workSummary: Partial<Record<WorkSummarySectionName, SubmittedSection>>;
}

interface LinkRequest {
  sessionId: string;
  relatedSessionId: string;
}

/** What every update of a Session answers with beside its own fields. */
const UPDATED = {
  session: SESSION,
  hint: oneOf(IN_PROGRESS_HINT),
  redactions: REDACTIONS,
  privateTagWarnings: PRIVATE_TAGS,
  server: SERVER,
} as const satisfies Shape;

function putUpdated(
  receipt: Pick<Receipt<typeof UPDATED>, "put">,
  result: Pick<Extract<MetadataResult, { outcome: "updated" }>, "session" | "redactions" | "privateTagWarnings">,
): void {
  putSession(receipt, result.session);
  if (result.session.verification?.status === "in_progress") receipt.put("hint", IN_PROGRESS_HINT);
  putRedactions(receipt, result.redactions);
  putPrivateTags(receipt, result.privateTagWarnings);
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** A place in a list the request sent, from 0; no such list of these operations holds more than 100. */
const POSITION: Leaf = { width: 2 };

/** `updateSessionMetadata` takes at most this many ids in each of its two Knowledge lists. */
const MAX_KNOWLEDGE_IDS = 30;
const KNOWLEDGE_WARNINGS = groupsOf(
  ["applied_not_found", "contradicted_not_found", "in_both_lists"],
  POSITION,
  2 * MAX_KNOWLEDGE_IDS,
);
/** What the store writes after the id it did not find; the tests hold this to its answers. */
const KNOWLEDGE_NOT_FOUND = ": Knowledge was not found in this project.";

const METADATA_SHAPES = {
  updated: {
    outcome: oneOf("updated"),
    ...UPDATED,
    // changedFilesDiffer ⟺ ¬Equal(submitted, persisted), as in a finalize receipt; the stored list is one read away.
    session: { ...SESSION, changedFilesDiffer: TRUE },
    gitOmitted: oneOf(...GIT_OMITTED_CODES),
    timestampWarnings: subsetOf("completed_before_started", "started_after_completed", "long_segment"),
    changedFileChangesFollowUp: { code: oneOf("change_status_missing"), missingCount: COUNT },
    knowledgeFeedback: { applied: COUNT, contradicted: COUNT },
    knowledgeWarnings: KNOWLEDGE_WARNINGS,
    knowledgeWarningsOmitted: COUNT,
  },
  rejected: {
    outcome: oneOf("rejected"),
    code: oneOf("commit_ambiguous", "commit_not_found", "commit_unresolvable"),
    field: oneOf("git.commitSha"),
    action: oneOf(COMMIT_ACTION),
    server: SERVER,
  },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<MetadataResult["outcome"], Shape>;

/**
 * Why the store warned of a time, read from the request and the record: a time sent that the record does not hold was
 * not applied, and any warning beyond those is the one of a segment longer than a week.
 */
function timestampCodes(
  input: MetadataRequest,
  session: WorkSessionRecord,
  warnings: readonly string[] | undefined,
): string[] | undefined {
  if (!warnings?.length) return undefined;
  const completedAt = input.completedAtNow ? session.updatedAt : input.completedAt;
  const codes: string[] = [];
  if (completedAt !== undefined && completedAt !== session.completedAt) codes.push("completed_before_started");
  if (input.startedAt !== undefined && input.startedAt !== session.startedAt) codes.push("started_after_completed");
  if (warnings.length > codes.length) codes.push("long_segment");
  return codes;
}

/**
 * The Knowledge ids that were not recorded as sent, by why, each as its first place in its own list (an id in both
 * lists: its place in appliedKnowledgeIds). One pass over the warnings and the two lists: O(n).
 */
function putKnowledgeWarnings(
  receipt: Pick<Receipt<(typeof METADATA_SHAPES)["updated"]>, "put">,
  input: MetadataRequest,
  warnings: readonly string[] | undefined,
): void {
  if (!warnings?.length) return;
  const contradicted = new Set(input.contradictedKnowledgeIds);
  const missing = new Set(
    warnings
      .filter((warning) => warning.endsWith(KNOWLEDGE_NOT_FOUND))
      .map((warning) => warning.slice(0, -KNOWLEDGE_NOT_FOUND.length)),
  );
  const entries: Array<[code: string, position: number]> = [];
  for (const [id, position] of positionsOf(input.appliedKnowledgeIds)) {
    if (contradicted.has(id)) entries.push(["in_both_lists", position]);
    else if (missing.has(id)) entries.push(["applied_not_found", position]);
  }
  for (const [id, position] of positionsOf(input.contradictedKnowledgeIds)) {
    if (missing.has(id)) entries.push(["contradicted_not_found", position]);
  }
  receipt.put("knowledgeWarnings", groupBy(KNOWLEDGE_WARNINGS, entries));
  if (warnings.length > entries.length) {
    receipt.put("knowledgeWarningsOmitted", count(warnings.length - entries.length));
  }
}

export function toSessionMetadataReceipt(
  input: MetadataRequest,
  result: MetadataResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "rejected") {
    const receipt = new Receipt(METADATA_SHAPES.rejected);
    receipt.put("outcome", result.outcome);
    receipt.put("code", result.code);
    receipt.put("field", result.field);
    receipt.put("action", COMMIT_ACTION);
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(METADATA_SHAPES.updated);
  receipt.put("outcome", result.outcome);
  putUpdated(receipt, result);
  if (input.changedFiles && !sameList(input.changedFiles, result.session.changedFiles)) {
    receipt.put("session.changedFilesDiffer", true);
  }
  receipt.put("gitOmitted", result.gitOmitted);
  receipt.put("timestampWarnings", timestampCodes(input, result.session, result.timestampWarnings));
  if (result.changedFileChangesFollowUp) {
    receipt.put("changedFileChangesFollowUp.code", "change_status_missing");
    receipt.put("changedFileChangesFollowUp.missingCount", count(result.changedFileChangesFollowUp.missingCount));
  }
  if (result.knowledgeFeedback) {
    receipt.put("knowledgeFeedback.applied", count(result.knowledgeFeedback.applied));
    receipt.put("knowledgeFeedback.contradicted", count(result.knowledgeFeedback.contradicted));
  }
  putKnowledgeWarnings(receipt, input, result.knowledgeWarnings);
  putServer(receipt, around.server);
  return receipt.value;
}

/** The key was used for another request, or for one an earlier version kept too little of to compare. */
const conflictShape = <Outcome extends string>(outcome: Outcome) =>
  ({ outcome: oneOf(outcome), cause: oneOf("content_differs", "unconfirmed"), server: SERVER }) as const;

/** The store names the cause in a sentence only; the tests hold this to the sentences it writes. */
function conflictReceipt(
  shape: ReturnType<typeof conflictShape>,
  result: { outcome: string; reason: string },
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(shape);
  receipt.put("outcome", result.outcome);
  receipt.put("cause", result.reason.includes("無法確認") ? "unconfirmed" : "content_differs");
  putServer(receipt, around.server);
  return receipt.value;
}

/** The write was refused whole; `currentVersion` is what the selection is made against again. */
const PRIVATE_SELECTION_REJECTED = {
  outcome: oneOf("private_selection_rejected"),
  reason: oneOf(...PRIVATE_SELECTION_REASONS),
  currentVersion: REVISION,
  server: SERVER,
} as const satisfies Shape;

function privateSelectionReceipt(
  result: Extract<SummaryResult, { outcome: "private_selection_rejected" }>,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(PRIVATE_SELECTION_REJECTED);
  receipt.put("outcome", result.outcome);
  receipt.put("reason", result.reason);
  receipt.put("currentVersion", within(result.currentVersion, REVISION));
  putServer(receipt, around.server);
  return receipt.value;
}

const SUMMARY_SHAPES = {
  summary_updated: { outcome: oneOf("summary_updated"), duplicate: BOOL, masked: TRUE, ...UPDATED },
  summary_update_idempotency_conflict: conflictShape("summary_update_idempotency_conflict"),
  private_selection_rejected: PRIVATE_SELECTION_REJECTED,
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<SummaryResult["outcome"], Shape>;

/**
 * `masked`: the text sent is not what the operation stores of it. Masking is a function of the request, so a replay
 * computes it again; what the field holds now (later writes included) is read from the Session.
 */
export function toSessionSummaryReceipt(
  input: SummaryRequest,
  result: SummaryResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "private_selection_rejected") return privateSelectionReceipt(result, around);
  if (result.outcome === "summary_update_idempotency_conflict") {
    return conflictReceipt(SUMMARY_SHAPES[result.outcome], result, around);
  }
  const receipt = new Receipt(SUMMARY_SHAPES.summary_updated);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  if (result.maskedRequest !== input.summary) receipt.put("masked", true);
  putUpdated(receipt, result);
  putServer(receipt, around.server);
  return receipt.value;
}

/**
 * A refusal of a text of a voided Session has no cause of its own: the project is recorded, and every other refusal
 * under a recorded project names one.
 */
const textRefusal = (result: Extract<TitleResult, { outcome: "skipped" }>) => ({
  projectStatus: result.projectStatus,
  cause: result.cause ?? (result.projectStatus === "tracked" ? "session_voided" : undefined),
});

const TITLE_SHAPES = {
  title_updated: {
    outcome: oneOf("title_updated"),
    duplicate: BOOL,
    previousTitle: DISPLAY_TEXT,
    previousTitleTruncated: TRUE,
    title: DISPLAY_TEXT,
    titleTruncated: TRUE,
    ...UPDATED,
  },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<TitleResult["outcome"], Shape>;

/** The title replaced, and the title stored where it is not the one sent: display texts, whole in work_get_session. */
export function toSessionTitleReceipt(
  input: TitleRequest,
  result: TitleResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(textRefusal(result), around);
  const receipt = new Receipt(TITLE_SHAPES.title_updated);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  const previous = displayText(result.previousTitle);
  receipt.put("previousTitle", previous.text);
  if (previous.truncated) receipt.put("previousTitleTruncated", true);
  if (result.session.title !== input.title) {
    const stored = displayText(result.session.title);
    receipt.put("title", stored.text);
    if (stored.truncated) receipt.put("titleTruncated", true);
  }
  putUpdated(receipt, result);
  putServer(receipt, around.server);
  return receipt.value;
}

const SECTIONS = [
  "outcomes",
  "scope",
  "decisions",
  "verification",
  "nextSteps",
] as const satisfies readonly WorkSummarySectionName[];
/** A section holds at most this many items. */
const MAX_SECTION_ITEMS = 20;
const MASKED_ITEMS = groupsOf(SECTIONS, POSITION, SECTIONS.length * MAX_SECTION_ITEMS);
const NEXT_STEPS_WARNINGS = groupsOf([...NEXT_STEP_CATEGORIES, UNKNOWN_CODE], POSITION, MAX_SECTION_ITEMS);

const WORK_SUMMARY_SHAPES = {
  work_summary_updated: {
    outcome: oneOf("work_summary_updated"),
    duplicate: BOOL,
    masked: MASKED_ITEMS,
    outstandingItems: { created: COUNT, retained: COUNT, reworded: COUNT, closed: COUNT },
    nextStepsWarnings: NEXT_STEPS_WARNINGS,
    ...UPDATED,
  },
  work_summary_update_idempotency_conflict: conflictShape("work_summary_update_idempotency_conflict"),
  private_selection_rejected: PRIVATE_SELECTION_REJECTED,
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<WorkSummaryResult["outcome"], Shape>;

/** As for a summary, `masked` is of this request alone: the places, by section, whose text is not stored as sent. */
export function toSessionWorkSummaryReceipt(
  input: WorkSummaryRequest,
  result: WorkSummaryResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(textRefusal(result), around);
  if (result.outcome === "private_selection_rejected") return privateSelectionReceipt(result, around);
  if (result.outcome === "work_summary_update_idempotency_conflict") {
    return conflictReceipt(WORK_SUMMARY_SHAPES[result.outcome], result, around);
  }
  const receipt = new Receipt(WORK_SUMMARY_SHAPES.work_summary_updated);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  const masked = SECTIONS.flatMap((section) =>
    (input.workSummary[section] ?? []).flatMap((item, position) =>
      (typeof item === "string" ? item : item.text) === result.maskedRequest[section]?.[position]
        ? []
        : [[section, position] as const],
    ),
  );
  receipt.put("masked", groupBy(MASKED_ITEMS, masked));
  for (const key of ["created", "retained", "reworded", "closed"] as const) {
    if (result.outstandingItems) receipt.put(`outstandingItems.${key}`, count(result.outstandingItems[key]));
  }
  const flagged = (result.nextStepsWarnings?.items ?? []).map((item) => [item.category, count(item.index)] as const);
  receipt.put("nextStepsWarnings", groupBy(NEXT_STEPS_WARNINGS, flagged));
  putUpdated(receipt, result);
  putServer(receipt, around.server);
  return receipt.value;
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
  work_update_session_metadata: answerBounds(METADATA_SHAPES),
  work_update_session_summary: answerBounds(SUMMARY_SHAPES),
  work_update_session_title: answerBounds(TITLE_SHAPES),
  work_update_session_work_summary: answerBounds(WORK_SUMMARY_SHAPES),
  work_void_session: answerBounds(VOID_SHAPES),
  work_link_sessions: answerBounds(LINK_SHAPES),
};
