import {
  clipToJsonWidth,
  FINALIZE_KEY_QUESTIONS,
  VERIFICATION_STATUSES,
  type FinalizeIdempotencyConflictResult,
  type FinalizeItemReason,
  type FinalizeKeyQuestion,
  type FinalizeReferenceReason,
  type FinalizeRejectionCode,
  type FinalizeSessionInput,
  type FinalizeTimeWarningCode,
  type NextStepsLack,
  type PrivateSelectionRejectedResult,
  type SessionLinkDirection,
  type SessionLinkRelation,
  type SessionSource,
  type TransientNextStepCategory,
  KEY_CONFLICT_CAUSES,
  RECORD_KEY_PREFIX,
  type FinalizeRejectionField,
} from "@work-intelligence/core";
import { isCommitSha, recordedVerification, type AgentStore } from "@work-intelligence/storage";
import { ASKED_DECISION, DECISION_QUESTIONS, DECISION_QUESTION_KEYS, askedDecisions } from "./decision-question.js";
import {
  EXECUTION_STATUSES,
  REVISION,
  SERVER,
  SKIPPED,
  STRUCTURED_EXTRA,
  putServer,
  skippedReceipt,
  type ReceiptSurroundings,
  UNREADABLE_PARTS,
  readableParts,
} from "./receipt-blocks.js";
import {
  BOOL,
  COUNT,
  ID,
  INSTANT,
  MAX_SECTION_ITEMS,
  Receipt,
  TRUE,
  boundOf,
  codeOf,
  count,
  instant,
  oneOf,
  subsetOf,
  within,
  type Leaf,
  type Shape,
  everyCode,
} from "./receipt-shape.js";
import { NOTE_ITEM, REPLACED_ITEM, notesOf, replacedItems } from "./write-notes.js";

type FinalizeResult = ReturnType<AgentStore["finalizeSession"]>;
type FinalizedResult = Extract<FinalizeResult, { outcome: "finalized" }>;
type RelatedOutstandingItems = NonNullable<FinalizedResult["relatedOutstandingItems"]>;

/** The request as the store read it; the receipt reads `changedFiles`, `startedAt` and `completedAt` of it. */
type FinalizeReceiptRequest = Partial<FinalizeSessionInput>;

/**
 * The finalize receipt's one limit (UTF-16 code units): max(T, S) ≤ 2,000 over every receipt the tool can return,
 * T the text block, S the JSON text of structuredContent.
 *
 * @internal test-only (exported for the bound's tests; the exit reads it here).
 */
export const FINALIZE_RECEIPT_BUDGET = 2000;

// `SHAPES` is the receipt's grammar (`receipt-shape.ts`). Lists are the only parts whose size depends on the data; they
// are filled last from what the limit leaves (`fill`), so the whole is within the limit by construction once
// bound(fixed part) is.

/** A project's id: this product makes it with `randomUUID`, 36 characters. */
const PROJECT_ID: Leaf = { width: 38 };
/** A full object id: 40 or 64 hexadecimal digits. */
const OID: Leaf = { width: 66 };

/**
 * What the Agent does for each `next` code, with the tool to call: the table the tool description prints, so a code
 * can only be written when its line exists.
 */
const NEXT_ACTIONS = {
  complete_start_record: "work_finalize_session again, same idempotencyKey",
  started_at_missing: "work_update_session_metadata { sessionId, startedAt }, only with evidence",
  verification_missing:
    "work_update_session_metadata { sessionId, verification } with the confirmed result, or not_run",
  changed_files_unconfirmed:
    "check the diff, then work_update_session_metadata { sessionId, changedFiles } ([] only if none changed)",
  change_status_missing:
    'work_update_session_metadata { sessionId, changedFilesMode: "merge", changedFileChanges } from the diff',
  summary_sections_missing: "work_update_session_work_summary { sessionId, mode: replace }, all five sections",
  summary_sections_unreadable:
    "stored text damaged: work_update_session_work_summary { sessionId, mode: replace }, all five sections",
  decisions_unsaid: "work_update_session_work_summary { sessionId, mode: patch, decisions with places, nextSteps }",
  verification_gaps_missing:
    "unverified scope named: resend verification whole with gaps via work_update_session_metadata",
  gaps_without_next_steps: "work_update_session_work_summary { sessionId, mode: patch, nextSteps }",
  knowledge_page_maintenance:
    "work_get_knowledge_page_context with reviewOnly: true (slugs: work_get_context pendingRequests.knowledgePages)",
} as const;
type NextCode = keyof typeof NEXT_ACTIONS;
const NEXT_CODES = Object.keys(NEXT_ACTIONS) as NextCode[];
/** The widest `next`: a result has one gaps hint and one of the sections, so the shorter code of each pair adds nothing. */
const WIDEST_NEXT = NEXT_CODES.filter(
  (code) => code !== "gaps_without_next_steps" && code !== "summary_sections_missing",
);

/** What each non-zero `counts` key says, for the same table; the detail is one read away. */
const COUNT_MEANINGS = {
  redacted: "sensitive values masked",
  notNeeded: "items closed as not_needed",
  held: "see notes",
  changeStatusMissing: "files without status",
  serverObservedChanges: "statuses added from Git",
  baselineExcluded: "baseline paths left out",
  baselineReattributed: "baseline paths you edited again",
  privateTagsUnclosed: "opening <private> tags saved as text (private-content guide)",
  privateTagsStray: "closing <private> tags as text",
} as const;
type CountKey = keyof typeof COUNT_MEANINGS;
const COUNT_KEYS = Object.keys(COUNT_MEANINGS) as CountKey[];

/** What each code of `timestampWarnings` says of the time, for the same table. */
const TIME_WARNINGS = {
  completed_long_ago: "kept",
  started_after_completed: "not applied",
  long_segment: "kept",
} as const satisfies Record<FinalizeTimeWarningCode, string>;
const TIME_WARNING_CODES = Object.keys(TIME_WARNINGS) as FinalizeTimeWarningCode[];

/** What to do about a `git.commitSha` the server could not resolve: one text for the three codes, which name why. */
export const COMMIT_ACTION = "git.commitSha did not name one commit here: send the full id or omit it";

/** Every reason the store gives for storing no Git facts when the request sent none (the receipt's `gitOmitted`). */
type GitOmittedCode = NonNullable<FinalizedResult["gitOmitted"]>;

/**
 * What to do when no HEAD was stored, written once for every cause: the one tool and the one argument that make the
 * Agent's own claim of its checkout, and why each cause left it unstored. The guide lines are made from this table, and
 * a cause the store can give but this table lacks does not compile.
 */
const GIT_OMITTED = {
  tool: "work_update_session_metadata",
  send: "git.commitSha",
  causes: {
    backfill: "not completed now",
    multiple_worktrees:
      "other worktrees, yours unconfirmed; a followed worktree: work_finalize_session from its folder",
    unreadable: "checkout or HEAD not proven",
  },
} as const satisfies { tool: string; send: string; causes: Record<GitOmittedCode, string> };
export const GIT_OMITTED_CODES = Object.keys(GIT_OMITTED.causes) as GitOmittedCode[];

/** What to do about a key that does not say which record a finalize is for: nothing was written. */
const KEY_QUESTION_ACTIONS = {
  which_record:
    "`candidates` used this key (madeHere: on this computer; deleted: more, gone). One is this work: work_finalize_session with its idempotencyKey; none: a new key",
  record_not_here: "not on this computer: ask the user to import it; new work: your own key",
  record_deleted: "the user deleted it for good: never record it again; other work: a new key",
} as const satisfies Record<FinalizeKeyQuestion, string>;

const ONE_LIST = "an id is in both lists of its kind: keep it in one";
/** A rejected request wrote nothing: what to change before sending it again with the same idempotencyKey. */
const REJECTION_ACTIONS = {
  both_lists: ONE_LIST,
  superseded_without_next_steps: "write workSummary.nextSteps or drop the superseded ids",
  knowledge_applied_and_contradicted: ONE_LIST,
  started_after_completed: "fix or omit startedAt",
  commit_ambiguous: COMMIT_ACTION,
  commit_not_found: COMMIT_ACTION,
  commit_unresolvable: COMMIT_ACTION,
} as const satisfies Record<FinalizeRejectionCode, string>;
const REJECTION_CODES = Object.keys(REJECTION_ACTIONS) as FinalizeRejectionCode[];
/** Why a private selection was refused (the private-content guide says what each asks for): the write stored nothing. */
export const PRIVATE_SELECTION_REASONS = everyCode<PrivateSelectionRejectedResult["reason"]>({
  stale_version: true,
  not_a_block: true,
  field_not_written: true,
  version_required: true,
});
const REJECTION_FIELDS = everyCode<FinalizeRejectionField>({
  supersededOutstandingItemIds: true,
  contradictedKnowledgeIds: true,
  startedAt: true,
  "git.commitSha": true,
});

/** What the request named and the Session still does not hold: an entry of one of these arguments of it. */
type LeftOut = FinalizeItemReason | FinalizeReferenceReason;
type LeftOutList = LeftOut["list"];

type CodeOf<List extends LeftOutList, Entry = LeftOut> = Entry extends LeftOut
  ? List extends Entry["list"]
    ? Entry["code"]
    : never
  : never;
/**
 * What still stands in the way of an entry of a list. both_lists never reaches a finalized receipt (REJECTION_ACTIONS),
 * and nor does a `NextStepsLack` from the call that writes; a repeat finds it only once the record has lost its nextSteps,
 * and it has no line here: the item is counted in `omitted`.
 */
type BlockedCode<List extends LeftOutList> = Exclude<CodeOf<List>, "both_lists" | NextStepsLack | "not_saved">;

const NOTHING_TO_DO = "nothing to do";
const ITEM_ACTIONS = {
  not_found: "see work_list_outstanding_items",
  other_project: NOTHING_TO_DO,
  already_completed: NOTHING_TO_DO,
  already_not_needed: "if this work did it, tell the user",
  reopened: "the user reopened it: ask first",
  source_voided: NOTHING_TO_DO,
  held_by_cleanup:
    "answer its request (requestId) via work_submit_outstanding_cleanup_proposals or ask the user to cancel it",
  not_earlier: NOTHING_TO_DO,
} as const satisfies Record<BlockedCode<"resolvedOutstandingItemIds">, string>;
const LEAVE_LINK = "leave it unless the user asks: work_link_sessions";
const LINK_ACTIONS = {
  same_session: NOTHING_TO_DO,
  related_not_found: "see work_list_sessions, then work_link_sessions",
  related_not_tracked: NOTHING_TO_DO,
  removed_by_person: LEAVE_LINK,
  linked_otherwise: LEAVE_LINK,
} as const satisfies Record<BlockedCode<"parentSessionId">, string>;
const KNOWLEDGE_ACTIONS = {
  not_found: "see work_search_knowledge",
  already_corrected: NOTHING_TO_DO,
} as const satisfies Record<BlockedCode<"appliedKnowledgeIds">, string>;
const PAGE_ACTIONS = {
  sections_unreadable: "tell the user, then work_save_knowledge_page with the whole page",
} as const satisfies Record<BlockedCode<"maintainedKnowledgePages">, string>;

/**
 * What to do about an entry of each list that something still stands in the way of, by its code. A list, or a code of
 * one, without its line does not compile.
 */
const UNRESOLVED_ACTIONS = {
  resolvedOutstandingItemIds: ITEM_ACTIONS,
  supersededOutstandingItemIds: ITEM_ACTIONS,
  parentSessionId: LINK_ACTIONS,
  relatedSessionIds: LINK_ACTIONS,
  appliedKnowledgeIds: KNOWLEDGE_ACTIONS,
  contradictedKnowledgeIds: KNOWLEDGE_ACTIONS,
  maintainedKnowledgePages: PAGE_ACTIONS,
} as const satisfies { [List in LeftOutList]: Record<BlockedCode<List>, string> };
const UNRESOLVED_LISTS = Object.keys(UNRESOLVED_ACTIONS) as LeftOutList[];

/** The lists an entry of can be left with nothing in its way. */
type SavedList = { [List in LeftOutList]: "not_saved" extends CodeOf<List> ? List : never }[LeftOutList];
/**
 * The call that saves an entry nothing stands in the way of (`not_saved`), which the entry itself carries: the tool, and
 * the argument whose default would save something else.
 */
const SAVED_BY = {
  resolvedOutstandingItemIds: { tool: "work_resolve_outstanding_items" },
  supersededOutstandingItemIds: { tool: "work_resolve_outstanding_items" },
  parentSessionId: { tool: "work_link_sessions", relation: "continues" },
  relatedSessionIds: { tool: "work_link_sessions" },
  appliedKnowledgeIds: { tool: "work_update_session_metadata" },
  contradictedKnowledgeIds: { tool: "work_update_session_metadata" },
} as const satisfies Record<SavedList, { tool: string; relation?: SessionLinkRelation }>;

/** The codes of an id that is not a row of this project's to name, or is a slug: the entry gives its place in the request. */
const NAMED_BY_PLACE: ReadonlySet<string> = new Set([
  "not_found",
  "other_project",
  "related_not_found",
  "related_not_tracked",
  "sections_unreadable",
] satisfies Array<BlockedCode<LeftOutList>>);

/** The key every list may hold beside its items. */
const LIST = { omitted: COUNT } as const satisfies Shape;
/** A list of at most 9 items: one for each text field, one for each note. */
const SHORT_LIST = { omitted: { width: 1 } } as const satisfies Shape;
/** A list whose search may have stopped before the end says that too. */
const SEARCHED_LIST = { ...LIST, partial: TRUE } as const satisfies Shape;

/** The kind of a stored `SessionCheckout`, or that none is stored. */
type CheckoutKind = "main" | "linked" | "unknown";
const CHECKOUT_KINDS = everyCode<CheckoutKind>({ main: true, linked: true, unknown: true });

/** The name of a worktree is one read away (work_get_session): a name has no bound the receipt could hold. */
function checkoutKind(stored: SessionSource | undefined): CheckoutKind {
  if (stored === undefined || stored === "unknown") return "unknown";
  return stored === "main" ? "main" : "linked";
}

const FINALIZED = {
  outcome: oneOf("finalized"),
  duplicate: BOOL,
  position: oneOf(...everyCode<NonNullable<FinalizedResult["position"]>>({ main: true, linked: true, none: true })),
  gitOmitted: oneOf(...GIT_OMITTED_CODES),
  session: {
    id: ID,
    // An id of this block was left out: `id` when it is absent, else `projectId`.
    idOmitted: oneOf("too_wide"),
    // Only for a folder that is not registered itself: which project the record went to.
    projectId: PROJECT_ID,
    executionStatus: oneOf(...EXECUTION_STATUSES),
    completedAt: INSTANT,
    updatedAt: INSTANT,
    writeRevision: REVISION,
    startedAt: INSTANT,
    // A reported start is what the Agent sent, so it is not answered.
    startedAtSource: oneOf(
      ...everyCode<Exclude<NonNullable<FinalizedResult["startedAtSource"]>, "reported">>({
        events: true,
        server_observed: true,
      }),
    ),
    verificationStatus: oneOf(...VERIFICATION_STATUSES),
    partiallyVerified: TRUE,
    changedFilesCount: COUNT,
    unreadable: UNREADABLE_PARTS,
    changedFilesDiffer: TRUE,
    checkout: oneOf(...CHECKOUT_KINDS),
    elsewhere: TRUE,
    commitSha: OID,
    voidedAt: INSTANT,
  },
  next: subsetOf(...WIDEST_NEXT),
  counts: Object.fromEntries(COUNT_KEYS.map((key) => [key, COUNT])) as Record<CountKey, Leaf>,
  server: SERVER,
  // Lists: the skeleton of each is part of the fixed bound, the items are not.
  replaced: SHORT_LIST,
  notes: SHORT_LIST,
  unresolved: LIST,
  timestampWarnings: LIST,
  nextStepsFlags: LIST,
  continued: SEARCHED_LIST,
  related: SEARCHED_LIST,
  knowledgeToReview: SEARCHED_LIST,
  unreportedKnowledge: LIST,
} as const satisfies Shape;

const SHAPES = {
  finalized: FINALIZED,
  skipped: SKIPPED,
  private_selection_rejected: {
    outcome: oneOf("private_selection_rejected"),
    sessionId: ID,
    sessionIdOmitted: oneOf("too_wide"),
    reason: oneOf(...PRIVATE_SELECTION_REASONS),
    currentVersion: REVISION,
    server: SERVER,
  },
  idempotency_conflict: {
    outcome: oneOf("idempotency_conflict"),
    cause: oneOf(...KEY_CONFLICT_CAUSES, "key_held_elsewhere", ...FINALIZE_KEY_QUESTIONS),
    sessionId: ID,
    sessionIdOmitted: oneOf("too_wide"),
    suggestedTool: oneOf("work_update_session_summary"),
    suggestedToolNeeds: oneOf("idempotencyKey"),
    server: SERVER,
    deleted: COUNT,
    candidates: LIST,
  },
  rejected: {
    outcome: oneOf("rejected"),
    code: oneOf(...REJECTION_CODES),
    field: oneOf(...REJECTION_FIELDS),
    ids: COUNT,
    server: SERVER,
  },
} as const satisfies Record<FinalizeResult["outcome"], Shape>;

export const NEXT_STEP_CATEGORIES = everyCode<TransientNextStepCategory>({
  uncommitted: true,
  not_pushed: true,
  pending_merge: true,
  ci_running: true,
  phase_not_started: true,
  scope_exclusion: true,
  unverified_platform: true,
  deferred_to_user: true,
});

/** The widest item of each list (JSON text). */
const ITEMS = {
  candidates: {
    idempotencyKey: { width: ID.width + RECORD_KEY_PREFIX.length },
    title: { width: 72 },
    summary: { width: 110 },
    completedAt: INSTANT,
    inProgress: TRUE,
    madeHere: TRUE,
    checkout: oneOf(...CHECKOUT_KINDS),
  },
  replaced: REPLACED_ITEM,
  notes: NOTE_ITEM,
  unresolved: {
    id: ID,
    index: COUNT,
    list: oneOf(...UNRESOLVED_LISTS),
    code: oneOf("not_saved", ...new Set(UNRESOLVED_LISTS.flatMap((list) => Object.keys(UNRESOLVED_ACTIONS[list])))),
    requestId: ID,
    tool: oneOf(...Object.values(SAVED_BY).map(({ tool }) => tool)),
    // of not_saved, the one to send; of linked_otherwise, the one stored
    relation: oneOf(...everyCode<SessionLinkDirection>({ continues: true, continued_by: true, related: true })),
  },
  timestampWarnings: { code: oneOf(...TIME_WARNING_CODES) },
  nextStepsFlags: { index: COUNT, category: oneOf(...NEXT_STEP_CATEGORIES) },
  originUnsaid: ASKED_DECISION,
  placesAllChanged: ASKED_DECISION,
  continued: { id: ID, sourceSessionId: ID, possiblyDone: TRUE, possibleDuplicateOf: COUNT },
  related: { id: ID, sourceSessionId: ID, possiblyDone: TRUE, possibleDuplicateOf: COUNT },
  knowledgeToReview: { id: ID },
  unreportedKnowledge: { id: ID },
} as const satisfies Record<string, Shape>;
type ListKey = keyof typeof ITEMS;

/** The room a list takes before its items: `,"key":{"items":[],"omitted":N,"partial":true}` at its widest. */
const LIST_FRAME = `{"items":[],}`.length + boundOf(SEARCHED_LIST);
/** A question may come without its items, so its frame is what says that they were left out: `,"key":{"omitted":N}`. */
const QUESTION_FRAME = `{"omitted":${MAX_SECTION_ITEMS}}`.length;
const frameOf = (key: ListKey, frame: number) => JSON.stringify(key).length + 2 + frame;

const { unreadable: _inPlaceOfOthers, ...WIDEST_SESSION } = FINALIZED.session;
const WIDEST: Record<FinalizeResult["outcome"], Shape> = {
  ...SHAPES,
  finalized: { ...FINALIZED, session: WIDEST_SESSION },
};

/**
 * @internal test-only: the two static bounds. `fixed[o]` is the widest receipt of outcome `o` with every list empty,
 * `structuredExtra` what structuredContent adds, and `questions` the frames of the two questions, which take the room the
 * fixed part leaves. The limit holds for every receipt iff every fixed bound plus the two is within it.
 *   |unreadable = P| <= sum over P of the keys left out for it => `session.unreadable` widens no receipt
 */
export const FINALIZE_RECEIPT_BOUNDS = {
  fixed: Object.fromEntries(Object.entries(WIDEST).map(([outcome, shape]) => [outcome, boundOf(shape)])) as Record<
    FinalizeResult["outcome"],
    number
  >,
  structuredExtra: STRUCTURED_EXTRA,
  questions: DECISION_QUESTION_KEYS.reduce((sum, key) => sum + frameOf(key, QUESTION_FRAME), 0),
  item: Object.fromEntries(Object.entries(ITEMS).map(([key, shape]) => [key, boundOf(shape)])) as Record<
    ListKey,
    number
  >,
};

/** One line per action, after the codes that call for it, in the order of the table. */
function actionLines(actions: Readonly<Record<string, string>>): string[] {
  const codes = Object.keys(actions);
  return [...new Set(Object.values(actions))].map(
    (action) => `- ${codes.filter((code) => actions[code] === action).join(", ")}: ${action}`,
  );
}

/**
 * The table of the tool description: one line per `next` code and per `counts` key, each with the tool to call.
 * Generated from the same tables the receipt is written from, so a code cannot exist without its line.
 */
export const FINALIZE_RECEIPT_GUIDE = [
  "`next` codes:",
  ...NEXT_CODES.map((code) => `- ${code}: ${NEXT_ACTIONS[code]}`),
  "`counts`:",
  ...COUNT_KEYS.map((key) => `- ${key}: ${COUNT_MEANINGS[key]}`),
  "`timestampWarnings` (fix: work_update_session_metadata { sessionId, startedAt }, only with evidence):",
  ...actionLines(TIME_WARNINGS),
  `\`gitOmitted\` (no HEAD stored; send your checkout's full HEAD as ${GIT_OMITTED.send} via ${GIT_OMITTED.tool}):`,
  ...GIT_OMITTED_CODES.map((code) => `- ${code}: ${GIT_OMITTED.causes[code]}`),
  "`position`: the folder you named; `session.checkout`: the stored kind (unknown = your claim or older; name `linked:<n>`: work_get_session); `session.elsewhere`: they differ. `session.projectId`: stored here through a followed worktree.",
  "`rejected` (fix, then work_finalize_session again, same idempotencyKey):",
  ...actionLines(REJECTION_ACTIONS),
  "`idempotency_conflict` about the key:",
  ...actionLines(KEY_QUESTION_ACTIONS),
  "`unresolved`: ids you sent, not done, by `list` (your argument; index: place in it) and `code`.",
  "- not_saved: call its `tool` now with this sessionId and the id (same list, or relatedSessionId with its `relation`)",
  ...[...new Set(Object.values(UNRESOLVED_ACTIONS))].flatMap((actions) => [
    `${UNRESOLVED_LISTS.filter((list) => UNRESOLVED_ACTIONS[list] === actions).join(", ")}:`,
    ...actionLines(actions),
  ]),
].join("\n");

type Candidate = Record<string, string | number | true | readonly string[] | undefined>;

/**
 * Fills the lists from what the limit leaves. Lists in the order given, each list's candidates in the order the store
 * ranked them; a candidate is priced once (the length of its JSON text and a separator) and a list takes its longest
 * affordable prefix, the rest counted in `omitted`. A `question` is paid for with the first item it asks about, so it is
 * there with one of them or not at all. One pass: O(k + L) for k candidates of L characters in all.
 * Returns nothing: the lists are written into `receipt`.
 */
function fill(
  receipt: Record<string, unknown>,
  left: number,
  lists: ReadonlyArray<{
    key: ListKey;
    question?: string;
    candidates: readonly Candidate[];
    uncounted?: number;
    partial?: boolean;
  }>,
): void {
  // A list that will be written takes its frame first, so the items of an earlier list never take a later list's room to
  // say what it left out.
  const active = lists.filter(({ candidates, uncounted = 0, partial }) => candidates.length + uncounted > 0 || partial);
  let room =
    left - active.reduce((sum, { key, question }) => sum + frameOf(key, question ? QUESTION_FRAME : LIST_FRAME), 0);
  for (const { key, question, candidates, uncounted = 0, partial } of active) {
    const items: Candidate[] = [];
    let opening = question ? `"question":${JSON.stringify(question)},"items":[],`.length : 0;
    for (const candidate of candidates) {
      const cost = opening + JSON.stringify(candidate).length + 1;
      if (cost > room) break;
      room -= cost;
      opening = 0;
      items.push(candidate);
    }
    const omitted = candidates.length - items.length + uncounted;
    if (items.length === 0 && omitted === 0 && !partial) continue;
    receipt[key] = {
      ...(items.length > 0 ? { ...(question ? { question } : {}), items } : {}),
      ...(omitted > 0 ? { omitted: count(omitted) } : {}),
      ...(partial ? { partial: true } : {}),
    };
  }
}

/** A pointer list: the item's own id and its source's, never its text; an id that does not fit is counted, not cut. */
function pointers(related: RelatedOutstandingItems | undefined): {
  candidates: Candidate[];
  uncounted: number;
  partial: boolean;
} {
  const candidates: Candidate[] = [];
  let unusable = 0;
  for (const item of related?.items ?? []) {
    const id = within(item.id, ID);
    const sourceSessionId = within(item.sourceSessionId, ID);
    if (!id || !sourceSessionId) unusable += 1;
    else {
      candidates.push({
        id,
        sourceSessionId,
        ...(item.possiblyDone ? { possiblyDone: true as const } : {}),
        ...(item.possibleDuplicateOf !== undefined ? { possibleDuplicateOf: count(item.possibleDuplicateOf) } : {}),
      });
    }
  }
  return {
    candidates,
    uncounted: unusable + count(related?.omitted),
    partial: related !== undefined && related.completeness.state !== "complete",
  };
}

/** The first position of each id in a list the request sent: O(n). */
export function positionsOf(values: readonly string[] | undefined): Map<string, number> {
  const positions = new Map<string, number>();
  for (const [index, value] of (values ?? []).entries()) if (!positions.has(value)) positions.set(value, index);
  return positions;
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** changedFilesDiffer ⟺ ¬Equal(submitted, persisted), in order, O(k); nothing is said of a list nobody can read. */
function filesDiffer(sent: readonly string[] | undefined, { changedFiles, unreadable }: FinalizedResult["session"]) {
  if (!sent || unreadable?.includes("changedFiles") || sameList(sent, changedFiles)) return undefined;
  return true;
}

/** One of each list in turn, each list in its own order (round-robin): a cut leaves something of every list. O(n). */
function inTurn<T>(lists: ReadonlyArray<readonly T[]>): T[] {
  const longest = Math.max(...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, rank) => lists.flatMap((list) => list.slice(rank, rank + 1))).flat();
}

/** What the request named that is still not done, as the receipt names it; what it cannot name is counted. */
function unresolvedEntries(
  input: FinalizeReceiptRequest,
  { outstandingItemWarnings: items, referenceWarnings: references = [] }: FinalizedResult,
): { candidates: Candidate[]; uncounted: number } {
  const places = {
    resolvedOutstandingItemIds: positionsOf(input.resolvedOutstandingItemIds),
    supersededOutstandingItemIds: positionsOf(input.supersededOutstandingItemIds),
    relatedSessionIds: positionsOf(input.relatedSessionIds),
    appliedKnowledgeIds: positionsOf(input.appliedKnowledgeIds),
    contradictedKnowledgeIds: positionsOf(input.contradictedKnowledgeIds),
    maintainedKnowledgePages: positionsOf(input.maintainedKnowledgePages),
  } satisfies Record<Exclude<LeftOutList, "parentSessionId">, Map<string, number>>;
  const named = (entry: LeftOut): Candidate[] => {
    const { id, list, code, requestId } = entry;
    const savedBy = entry.code === "not_saved" ? SAVED_BY[entry.list] : {};
    if (code === "both_lists" || code === "no_next_steps" || code === "next_steps_unreadable") return []; // no line in the guide
    if (NAMED_BY_PLACE.has(code)) {
      if (list === "parentSessionId") return [{ list, code }];
      const index = places[list].get(id);
      return index === undefined ? [] : [{ list, code, index }];
    }
    if (!within(id, ID) || (requestId !== undefined && !within(requestId, ID))) return [];
    return [
      {
        id,
        list,
        code: codeOf(ITEMS.unresolved.code, code),
        ...(requestId !== undefined ? { requestId } : {}),
        ...savedBy,
        ...(entry.code === "linked_otherwise" ? { relation: entry.relation } : {}),
      },
    ];
  };
  const leftOut: readonly LeftOut[] = [...(items?.reasons ?? []), ...references];
  const candidates = inTurn(UNRESOLVED_LISTS.map((list) => leftOut.filter((entry) => entry.list === list))).flatMap(
    named,
  );
  // Every id left out is counted once: the ones that cannot be shown go to `omitted`.
  const total = (items?.unresolvedIds.length ?? 0) + (items?.unsupersededIds?.length ?? 0) + references.length;
  return { candidates, uncounted: Math.max(0, total - candidates.length) };
}

/** What the Agent still has to do for the record it sent, in the order it is told. */
function nextCodes(input: FinalizeReceiptRequest, result: FinalizedResult): NextCode[] {
  const { session } = result;
  const next: NextCode[] = [];
  // Only a start record sent is one the Agent still has to complete: a completion sent again to a record someone set back
  // to in progress is answered as it stands.
  if (
    session.verification?.status === "in_progress" &&
    !input.completedAt &&
    input.verification?.status === "in_progress"
  ) {
    next.push("complete_start_record");
  }
  if (!session.startedAt && !input.completedAt) next.push("started_at_missing");
  if (result.verificationFollowUp) next.push("verification_missing");
  if (result.changedFilesFollowUp) next.push("changed_files_unconfirmed");
  if (result.changedFileChangesFollowUp) next.push("change_status_missing");
  if (result.workSummaryFollowUp) {
    next.push(session.unreadable?.includes("workSummary") ? "summary_sections_unreadable" : "summary_sections_missing");
  }
  if (result.decisionsUnsaid) next.push("decisions_unsaid");
  if (result.verificationGapsHint) {
    next.push(session.verification?.gaps?.length ? "gaps_without_next_steps" : "verification_gaps_missing");
  }
  if (result.knowledgePageMaintenanceHint) next.push("knowledge_page_maintenance");
  return next;
}

function finalizedReceipt(
  input: FinalizeReceiptRequest,
  result: FinalizedResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const { session } = result;
  const receipt = new Receipt(SHAPES.finalized);
  const inProgress = session.verification?.status === "in_progress";
  receipt.put("outcome", "finalized");
  receipt.put("duplicate", result.duplicate);
  const id = within(session.id, ID);
  receipt.put("session.id", id);
  if (!id) receipt.put("session.idOmitted", "too_wide");
  // The stored value is always "completed": while verification is in_progress it would read as finished, so it is left out.
  if (!inProgress) receipt.put("session.executionStatus", session.executionStatus);
  receipt.put("session.completedAt", instant(session.completedAt));
  receipt.put("session.updatedAt", instant(session.updatedAt));
  // What the next in-place write of this Session is made against, where the receipt itself leads to one: a start record
  // is completed in place, and a block stored as text is sent again with a selection. Any other write begins from a
  // read of the Session, which carries it.
  if (inProgress || result.privateTagWarnings)
    receipt.put("session.writeRevision", within(session.writeRevision, REVISION));
  if (session.startedAt !== input.startedAt) receipt.put("session.startedAt", instant(session.startedAt));
  if (session.startedAt && !input.startedAt && result.startedAtSource !== "reported") {
    receipt.put("session.startedAtSource", result.startedAtSource);
  }
  // changedFilesCount = |persisted|, where it can be read.
  const { changedFilesCount, unreadable } = readableParts(session);
  receipt.put("session.verificationStatus", session.verification?.status);
  receipt.put("session.partiallyVerified", recordedVerification(session.verification).partiallyVerified);
  receipt.put("session.changedFilesCount", changedFilesCount);
  receipt.put("session.unreadable", unreadable);
  receipt.put("session.changedFilesDiffer", filesDiffer(input.changedFiles, session));
  receipt.put("position", result.position);
  receipt.put("gitOmitted", result.gitOmitted);
  receipt.put("session.checkout", checkoutKind(session.checkout));
  if (result.elsewhere) receipt.put("session.elsewhere", true);
  if (result.attributed) {
    const projectId = within(session.projectId, PROJECT_ID);
    receipt.put("session.projectId", projectId);
    if (!projectId) receipt.put("session.idOmitted", "too_wide");
  }
  // A HEAD is shown only as a full object id of a checkout that observed it; a claim or any other text is not shown.
  if (session.checkout !== undefined && typeof session.commitSha === "string" && isCommitSha(session.commitSha)) {
    receipt.put("session.commitSha", session.commitSha);
  }
  receipt.put("session.voidedAt", instant(session.voided?.at));

  const next = nextCodes(input, result);
  if (next.length > 0) receipt.put("next", next);

  const counts: Record<CountKey, unknown> = {
    redacted: result.redactions?.total,
    notNeeded: result.nextStepsRewrite?.notNeededIds.length,
    held: result.heldItems,
    changeStatusMissing: result.changedFileChangesFollowUp?.missingCount,
    serverObservedChanges: result.changedFileChangesSource?.serverObservedGit,
    baselineExcluded: result.baselineChangedFiles?.excluded,
    baselineReattributed: result.baselineChangedFiles?.reattributed,
    privateTagsUnclosed: result.privateTagWarnings?.unclosed,
    privateTagsStray: result.privateTagWarnings?.stray,
  };
  for (const key of COUNT_KEYS) if (count(counts[key]) > 0) receipt.put(`counts.${key}`, count(counts[key]));
  putServer(receipt, around.server);

  // `total` also counts what the store found and did not list.
  const ids = (values: ReadonlyArray<{ id: string }> = [], total?: number) => {
    const candidates: Candidate[] = values.flatMap(({ id: value }) => (within(value, ID) ? [{ id: value }] : []));
    return { candidates, uncounted: Math.max(values.length, count(total)) - candidates.length };
  };
  const fixed = JSON.stringify(receipt.value).length;
  fill(receipt.value, FINALIZE_RECEIPT_BUDGET - STRUCTURED_EXTRA - fixed, [
    // The sentences first: a field left out is found in the history they name.
    { key: "notes", candidates: notesOf({ ...result, held: result.heldItems, voided: Boolean(session.voided) }) },
    { key: "replaced", candidates: replacedItems(result) },
    { key: "unresolved", ...unresolvedEntries(input, result) },
    { key: "timestampWarnings", candidates: (result.timestampWarningCodes ?? []).map((code) => ({ code })) },
    {
      key: "nextStepsFlags",
      candidates: (result.nextStepsWarnings?.items ?? []).map((item) => ({
        index: count(item.index),
        category: codeOf(ITEMS.nextStepsFlags.category, item.category),
      })),
    },
    ...DECISION_QUESTION_KEYS.map((key) => ({
      key,
      question: DECISION_QUESTIONS[key],
      candidates: askedDecisions(result, key),
    })),
    { key: "continued", ...pointers(result.continuedOutstandingItems) },
    { key: "related", ...pointers(result.relatedOutstandingItems) },
    {
      key: "knowledgeToReview",
      ...ids(result.knowledgeToReview, result.knowledgeToReviewTotal),
      partial: result.knowledgeToReviewTruncated === true,
    },
    { key: "unreportedKnowledge", ...ids(result.unreportedKnowledge?.items, result.unreportedKnowledge?.total) },
  ]);
  return receipt.value;
}

/** What a key conflict is about. A key held by another project names no Session: nothing of that record is disclosed. */
function conflictCause({ cause, sessionId }: FinalizeIdempotencyConflictResult): string {
  return cause ?? (sessionId === undefined ? "key_held_elsewhere" : "content_differs");
}

function keyConflictReceipt(
  result: FinalizeIdempotencyConflictResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(SHAPES.idempotency_conflict);
  receipt.put("outcome", "idempotency_conflict");
  receipt.put("cause", conflictCause(result));
  if (result.sessionId !== undefined) {
    const id = within(result.sessionId, ID);
    receipt.put("sessionId", id);
    if (!id) receipt.put("sessionIdOmitted", "too_wide");
  }
  receipt.put("suggestedTool", result.suggestedTool);
  // Its own key beside the sessionId above: a caller that copies the two alone is refused.
  if (result.suggestedTool) receipt.put("suggestedToolNeeds", "idempotencyKey");
  putServer(receipt, around.server);
  const { items = [], total = 0, deleted = 0 } = result.candidates ?? {};
  if (deleted > 0) receipt.put("deleted", count(deleted));
  // A key that does not fit names nothing the Agent could send: its record is counted, not shown.
  const candidates = items.flatMap((item): Candidate[] => {
    const idempotencyKey = within(item.idempotencyKey, ITEMS.candidates.idempotencyKey);
    if (!idempotencyKey) return [];
    return [
      {
        idempotencyKey,
        title: clipToJsonWidth(item.title, ITEMS.candidates.title.width).text,
        summary: clipToJsonWidth(item.summary, ITEMS.candidates.summary.width).text,
        completedAt: instant(item.completedAt),
        ...(item.inProgress ? { inProgress: true as const } : {}),
        ...(item.madeHere ? { madeHere: true as const } : {}),
        checkout: checkoutKind(item.checkout),
      },
    ];
  });
  fill(receipt.value, FINALIZE_RECEIPT_BUDGET - STRUCTURED_EXTRA - JSON.stringify(receipt.value).length, [
    { key: "candidates", candidates, uncounted: total - candidates.length },
  ]);
  return receipt.value;
}

/**
 * The finalize receipt: one bounded value, the same in the text block and in structuredContent. It says what happened
 * (written, repeated, refused, skipped), which Session, the confirmed facts, and what the next step needs, as codes,
 * flags, counts and ids; every detail is one read away (`work_get_session`, `work_list_outstanding_items`,
 * `work_get_project_status`). A refused or skipped request is a domain outcome: nothing was written.
 */
export function toFinalizeReceipt(
  input: FinalizeReceiptRequest,
  result: FinalizeResult,
  around: ReceiptSurroundings = {},
): Record<string, unknown> {
  if (result.outcome === "finalized") return finalizedReceipt(input, result, around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "idempotency_conflict") return keyConflictReceipt(result, around);
  if (result.outcome === "private_selection_rejected") {
    const receipt = new Receipt(SHAPES.private_selection_rejected);
    receipt.put("outcome", "private_selection_rejected");
    // The write was refused whole; the Session's revision as it is now is what the selection is made against again.
    const id = within(result.sessionId, ID);
    receipt.put("sessionId", id);
    if (!id) receipt.put("sessionIdOmitted", "too_wide");
    receipt.put("reason", result.reason);
    if (result.currentVersion !== undefined) receipt.put("currentVersion", within(result.currentVersion, REVISION));
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(SHAPES.rejected);
  receipt.put("outcome", "rejected");
  receipt.put("code", result.code);
  receipt.put("field", result.field);
  if (result.ids) receipt.put("ids", count(result.ids.length));
  putServer(receipt, around.server);
  return receipt.value;
}

/** The update receipts' sentence for a start record (they are not under the finalize limit). */
export const IN_PROGRESS_HINT = "Start record: finalize again with the same idempotencyKey to complete it.";
