import {
  INVALID_LINK_CODES,
  KEY_CONFLICT_CAUSES,
  KNOWLEDGE_FEEDBACK_WARNING_CODES,
  TIMESTAMP_WARNING_CODES,
  type KeyConflictCause,
  type GitRejectionCode,
  type KeptUnlisted,
  type SessionSideEffects,
} from "@work-intelligence/core";
import type { AgentStore } from "@work-intelligence/storage";
import { ID_RULE } from "./agent-form.js";
import { ASKED_DECISION, DECISION_QUESTIONS, DECISION_QUESTION_KEYS, askedDecisions } from "./decision-question.js";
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
  VALUE_UNREADABLE,
  answerBounds,
  notFoundReceipt,
  putPrivateTags,
  putRedactions,
  putServer,
  putSession,
  skippedReceipt,
  valueUnreadableReceipt,
  type ReceiptSurroundings,
} from "./receipt-blocks.js";
import {
  BOOL,
  COUNT,
  DISPLAY_TEXT,
  MAX_SECTION_ITEMS,
  POSITION,
  Receipt,
  TRUE,
  UNKNOWN_CODE,
  count,
  displayText,
  groupBy,
  groupsOf,
  listOf,
  oneOf,
  subsetOf,
  within,
  type Shape,
  everyCode,
} from "./receipt-shape.js";
import { WRITE_NOTES, notesLeaf, putNotes, putReplaced } from "./write-notes.js";

type MetadataResult = ReturnType<AgentStore["updateSessionMetadata"]>;
type SummaryResult = ReturnType<AgentStore["updateSessionSummary"]>;
type TitleResult = ReturnType<AgentStore["updateSessionTitle"]>;
type WorkSummaryResult = ReturnType<AgentStore["updateSessionWorkSummary"]>;
type VoidResult = ReturnType<AgentStore["setSessionVoid"]>;
type LinkResult = ReturnType<AgentStore["linkSessions"]>;
type WorkSessionRecord = Extract<MetadataResult, { outcome: "updated" }>["session"];
type WorkSummarySectionName = keyof NonNullable<WorkSessionRecord["workSummary"]>;

type SubmittedSection = ReadonlyArray<string | { text: string }>;

interface MetadataRequest {
  changedFiles?: readonly string[];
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

/** What every update of a Session answers with beside its own fields. */
const UPDATED = {
  session: SESSION,
  hint: oneOf(IN_PROGRESS_HINT),
  redactions: REDACTIONS,
  privateTagWarnings: PRIVATE_TAGS,
  ...WRITE_NOTES,
  server: SERVER,
} as const satisfies Shape;

function putUpdated(
  receipt: Pick<Receipt<typeof UPDATED>, "put">,
  result: Pick<
    Extract<MetadataResult, { outcome: "updated" }>,
    "session" | "redactions" | "privateTagWarnings" | keyof SessionSideEffects
  >,
  items?: { held?: number; heldForReview?: number } & KeptUnlisted,
): void {
  putSession(receipt, result.session);
  putReplaced(receipt, { ...result, ...items, voided: Boolean(result.session.voided) });
  if (result.session.verification?.status === "in_progress") receipt.put("hint", IN_PROGRESS_HINT);
  putRedactions(receipt, result.redactions);
  putPrivateTags(receipt, result.privateTagWarnings);
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** `updateSessionMetadata` takes at most this many ids in each of its two Knowledge lists. */
const MAX_KNOWLEDGE_IDS = 30;
const KNOWLEDGE_WARNINGS = groupsOf(KNOWLEDGE_FEEDBACK_WARNING_CODES, POSITION, 2 * MAX_KNOWLEDGE_IDS);

const METADATA_SHAPES = {
  updated: {
    outcome: oneOf("updated"),
    ...UPDATED,
    // changedFilesDiffer ⟺ ¬Equal(submitted, persisted), as in a finalize receipt; the stored list is one read away.
    session: { ...SESSION, changedFilesDiffer: TRUE },
    gitOmitted: oneOf(...GIT_OMITTED_CODES),
    timestampWarnings: subsetOf(...TIMESTAMP_WARNING_CODES),
    changedFileChangesFollowUp: { code: oneOf("change_status_missing"), missingCount: COUNT },
    knowledgeFeedback: { applied: COUNT, contradicted: COUNT },
    knowledgeWarnings: KNOWLEDGE_WARNINGS,
    knowledgeWarningsOmitted: COUNT,
  },
  rejected: {
    outcome: oneOf("rejected"),
    code: oneOf(
      ...everyCode<GitRejectionCode>({ commit_ambiguous: true, commit_not_found: true, commit_unresolvable: true }),
    ),
    field: oneOf("git.commitSha"),
    action: oneOf(COMMIT_ACTION),
    server: SERVER,
  },
  stored_value_unreadable: VALUE_UNREADABLE,
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<MetadataResult["outcome"], Shape>;

/**
 * The Knowledge ids that were not recorded as sent, by the store's code, each as its first place in the list the code
 * is of (an id in both lists: its place in appliedKnowledgeIds). One pass over the warnings and the two lists: O(n).
 */
function putKnowledgeWarnings(
  receipt: Pick<Receipt<(typeof METADATA_SHAPES)["updated"]>, "put">,
  input: MetadataRequest,
  warned: Extract<MetadataResult, { outcome: "updated" }>["knowledgeWarningItems"],
): void {
  if (!warned?.length) return;
  const applied = positionsOf(input.appliedKnowledgeIds);
  const contradicted = positionsOf(input.contradictedKnowledgeIds);
  const entries = warned.flatMap(({ id, code }) => {
    const position = (code.startsWith("contradicted_") ? contradicted : applied).get(id);
    return position === undefined ? [] : [[code, position] as const];
  });
  receipt.put("knowledgeWarnings", groupBy(KNOWLEDGE_WARNINGS, entries));
  if (warned.length > entries.length) receipt.put("knowledgeWarningsOmitted", count(warned.length - entries.length));
}

export function toSessionMetadataReceipt(
  input: MetadataRequest,
  result: MetadataResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "stored_value_unreadable") return valueUnreadableReceipt(result, around);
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
  receipt.put("timestampWarnings", result.timestampWarningCodes);
  if (result.changedFileChangesFollowUp) {
    receipt.put("changedFileChangesFollowUp.code", "change_status_missing");
    receipt.put("changedFileChangesFollowUp.missingCount", count(result.changedFileChangesFollowUp.missingCount));
  }
  if (result.knowledgeFeedback) {
    receipt.put("knowledgeFeedback.applied", count(result.knowledgeFeedback.applied));
    receipt.put("knowledgeFeedback.contradicted", count(result.knowledgeFeedback.contradicted));
  }
  putKnowledgeWarnings(receipt, input, result.knowledgeWarningItems);
  putServer(receipt, around.server);
  return receipt.value;
}

/** The key was used for another request, or for one an earlier version kept too little of to compare. */
const conflictShape = <Outcome extends string>(outcome: Outcome) =>
  ({ outcome: oneOf(outcome), cause: oneOf(...KEY_CONFLICT_CAUSES), server: SERVER }) as const;

function conflictReceipt(
  shape: ReturnType<typeof conflictShape>,
  result: { outcome: string; cause: KeyConflictCause },
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(shape);
  receipt.put("outcome", result.outcome);
  receipt.put("cause", result.cause);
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
  if (result.outcome === "skipped") return skippedReceipt(result, around);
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

const SECTIONS = everyCode<WorkSummarySectionName>({
  outcomes: true,
  scope: true,
  decisions: true,
  verification: true,
  nextSteps: true,
});
const MASKED_ITEMS = groupsOf(SECTIONS, POSITION, SECTIONS.length * MAX_SECTION_ITEMS);
const NEXT_STEPS_WARNINGS = groupsOf([...NEXT_STEP_CATEGORIES, UNKNOWN_CODE], POSITION, MAX_SECTION_ITEMS);

const askedOf = (question: string) => ({
  question: oneOf(question),
  items: listOf(ASKED_DECISION, MAX_SECTION_ITEMS),
  omitted: COUNT,
});

const WORK_SUMMARY_SHAPES = {
  work_summary_updated: {
    outcome: oneOf("work_summary_updated"),
    duplicate: BOOL,
    masked: MASKED_ITEMS,
    outstandingItems: { created: COUNT, retained: COUNT, reworded: COUNT, notNeeded: COUNT, held: COUNT },
    nextStepsWarnings: NEXT_STEPS_WARNINGS,
    decisionsUnsaid: listOf(POSITION, MAX_SECTION_ITEMS),
    originUnsaid: askedOf(DECISION_QUESTIONS.originUnsaid),
    placesAllChanged: askedOf(DECISION_QUESTIONS.placesAllChanged),
    ...UPDATED,
  },
  work_summary_update_idempotency_conflict: conflictShape("work_summary_update_idempotency_conflict"),
  private_selection_rejected: PRIVATE_SELECTION_REJECTED,
  stored_value_unreadable: VALUE_UNREADABLE,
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
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "private_selection_rejected") return privateSelectionReceipt(result, around);
  if (result.outcome === "stored_value_unreadable") return valueUnreadableReceipt(result, around);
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
  // What a write closes by taking it off the list is not needed, as finalize says it; it is not work done.
  for (const [key, counted] of [
    ["created", "created"],
    ["retained", "retained"],
    ["reworded", "reworded"],
    ["notNeeded", "closed"],
    ["held", "held"],
  ] as const) {
    const items = result.outstandingItems?.[counted];
    if (items !== undefined) receipt.put(`outstandingItems.${key}`, count(items));
  }
  const flagged = (result.nextStepsWarnings?.items ?? []).map((item) => [item.category, count(item.index)] as const);
  receipt.put("nextStepsWarnings", groupBy(NEXT_STEPS_WARNINGS, flagged));
  receipt.put("decisionsUnsaid", result.decisionsUnsaid);
  for (const key of DECISION_QUESTION_KEYS) {
    const { candidates, uncounted } = askedDecisions(result, key);
    if (candidates.length > 0) {
      receipt.put(`${key}.question`, DECISION_QUESTIONS[key]);
      receipt.put(`${key}.items`, candidates);
    }
    if (uncounted > 0) receipt.put(`${key}.omitted`, uncounted);
  }
  putUpdated(receipt, result, { ...result.leftOpen, keptUnlisted: result.keptUnlisted });
  putServer(receipt, around.server);
  return receipt.value;
}

const VOID_SHAPES = {
  session_void_updated: {
    outcome: oneOf("session_void_updated"),
    duplicate: BOOL,
    session: SESSION,
    outstandingItems: { pending: COUNT, closed: COUNT },
    notes: notesLeaf(["convention_withdrawn", "convention_stays_withdrawn", "closed_items_stay"]),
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
  if (result.outstandingItems) {
    receipt.put("outstandingItems.pending", count(result.outstandingItems.pending));
    receipt.put("outstandingItems.closed", count(result.outstandingItems.closed));
  }
  putNotes(receipt, { ...result, closedStay: result.outstandingItems?.closed });
  putRedactions(receipt, result.redactions);
  putServer(receipt, around.server);
  return receipt.value;
}

const LINK_SHAPES = {
  session_link_updated: {
    outcome: oneOf("session_link_updated"),
    duplicate: BOOL,
    relation: oneOf("continues", "continued_by", "related"),
    links: COUNT,
    notes: notesLeaf(["voided"]),
    server: SERVER,
  },
  invalid_link: {
    outcome: oneOf("invalid_link"),
    code: oneOf(...INVALID_LINK_CODES),
    idRule: oneOf(ID_RULE),
    server: SERVER,
  },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<LinkResult["outcome"], Shape>;

/** The pair's link as stored and how many links the Session has; the links are read with work_get_session. */
export function toSessionLinkReceipt(result: LinkResult, around: ReceiptSurroundings): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "invalid_link") {
    const receipt = new Receipt(LINK_SHAPES.invalid_link);
    receipt.put("outcome", result.outcome);
    receipt.put("code", result.code);
    if (result.code === "related_not_found") receipt.put("idRule", ID_RULE);
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(LINK_SHAPES.session_link_updated);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  if (result.relation) receipt.put("relation", result.relation);
  receipt.put("links", count(result.links.total));
  putNotes(receipt, { voided: result.voided });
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
