import {
  CURSOR_DATABASE_HASH_LENGTH,
  VERIFICATION_STATUSES,
  type ExecutionStatus,
  type FinalizeRejectionCode,
  type FinalizeSessionInput,
  type OutstandingItemRejectionCode,
  type PrivateSelectionRejectedResult,
  type TransientNextStepCategory,
} from "@work-intelligence/core";
import { isCommitSha, type WorkIntelligenceStore } from "@work-intelligence/storage";

type FinalizeResult = ReturnType<WorkIntelligenceStore["finalizeSession"]>;
type FinalizedResult = Extract<FinalizeResult, { outcome: "finalized" }>;
type RelatedOutstandingItems = NonNullable<FinalizedResult["relatedOutstandingItems"]>;

/** The request as the store read it; the receipt reads `changedFiles`, `startedAt` and `completedAt` of it. */
type FinalizeReceiptRequest = Partial<FinalizeSessionInput>;

/** What the caller's wrapper knows and the store does not. */
export interface FinalizeReceiptSurroundings {
  server?: {
    restartRequired: boolean;
    monitoringAvailable: boolean;
    updateAvailable?: boolean;
    launcher?: { version: number; restartRequired: boolean };
  };
  /** How many registered projects match an unregistered folder; the list itself is `work_get_project_status`'s. */
  matchingProjects?: number;
}

/**
 * The finalize receipt's one limit (UTF-16 code units): max(T, S) ≤ 2,000 over every receipt the tool can return,
 * T the text block, S the JSON text of structuredContent.
 *
 * @internal test-only (exported for the bound's tests; the exit reads it here).
 */
export const FINALIZE_RECEIPT_BUDGET = 2000;

/*
 * The receipt is a word of a finite grammar. `SHAPES` names every key it may hold and, for each leaf, the widest JSON
 * text the leaf may take; `Receipt.put` writes a leaf only through that table and refuses a wider one. So for a shape σ
 *
 *   |JSON(r)| ≤ bound(σ),   bound(object) = 2 + Σ over keys k of (|JSON(k)| + 1 + bound(child k)) + (n − 1),
 *                           bound(leaf)   = its width,
 *
 * whatever the store, an import or a request put in the values: a value that would be wider is left out (its fallback
 * has a fixed width), never cut. Lists are the only parts whose size depends on the data; they are filled last from
 * what the limit leaves (`fill`), so the whole is within the limit by construction once bound(fixed part) is.
 */
type Leaf = { readonly width: number };
type Shape = { readonly [key: string]: Leaf | Shape };

const isLeaf = (node: Leaf | Shape): node is Leaf => typeof (node as Leaf).width === "number";

/** @internal test-only (the bound of a shape, by the formula above). */
export function boundOf(node: Leaf | Shape): number {
  if (isLeaf(node)) return node.width;
  const keys = Object.keys(node);
  return (
    2 +
    keys.reduce((sum, key) => sum + JSON.stringify(key).length + 1 + boundOf(node[key]!), 0) +
    Math.max(0, keys.length - 1)
  );
}

const EXECUTION_STATUSES = ["completed"] as const satisfies readonly ExecutionStatus[];

/** One of a closed set of literals. */
const oneOf = (...values: readonly string[]): Leaf => ({ width: Math.max(...values.map((value) => value.length)) + 2 });
/** A subset of a closed set, each member at most once. */
const subsetOf = (...values: readonly string[]): Leaf => ({
  width: 2 + values.reduce((sum, value) => sum + value.length + 2, 0) + Math.max(0, values.length - 1),
});

/** The widest count the receipt writes; a larger one reads as this (no stored list reaches it). */
const MAX_COUNT = 9_999_999;
const COUNT: Leaf = { width: String(MAX_COUNT).length };
const TRUE: Leaf = { width: 4 };
const BOOL: Leaf = { width: 5 };
/** An id whose JSON text is at most this wide (a UUID's is 38; a 64-character id without escapes fits). Never cut. */
const ID: Leaf = { width: 66 };
/** A project's id: this product makes it with `randomUUID`, 36 characters. */
const PROJECT_ID: Leaf = { width: 38 };
/** A full object id: 40 or 64 hexadecimal digits. */
const OID: Leaf = { width: 66 };
const INSTANT: Leaf = { width: 26 };
/** A Session's `writeRevision`: the database hash, a dot and a safe integer (`sessionRevision`), in quotes. */
const REVISION: Leaf = { width: CURSOR_DATABASE_HASH_LENGTH + 1 + String(Number.MAX_SAFE_INTEGER).length + 2 };

/**
 * What the Agent does for each `next` code, with the tool to call: the table the tool description prints, so a code
 * can only be written when its line exists.
 */
const NEXT_ACTIONS = {
  complete_start_record: "start record saved; finalize again with the same idempotencyKey to complete it",
  started_at_missing: "work_update_session_metadata { sessionId, startedAt }, only with evidence; never estimate",
  verification_missing:
    "work_update_session_metadata { sessionId, verification } with the confirmed result, or not_run",
  changed_files_unconfirmed:
    "check the diff, then work_update_session_metadata { sessionId, changedFiles } ([] only if none changed)",
  change_status_missing:
    'work_update_session_metadata { sessionId, changedFilesMode: "merge", changedFileChanges } from the diff',
  summary_sections_missing: "work_update_session_work_summary { sessionId, mode: replace } with all five sections",
  verification_gaps_missing:
    "passed but the text names unverified scope: resend verification whole with gaps via work_update_session_metadata",
  gaps_without_next_steps:
    "gaps recorded but nextSteps empty: work_update_session_work_summary { sessionId, mode: patch, nextSteps }",
  knowledge_page_maintenance:
    "work_get_knowledge_page_context with reviewOnly: true (slugs: pendingRequests.knowledgePages of work_get_context)",
} as const;
type NextCode = keyof typeof NEXT_ACTIONS;
const NEXT_CODES = Object.keys(NEXT_ACTIONS) as NextCode[];

/** What each non-zero `counts` key says, for the same table; the detail is one read away. */
const COUNT_MEANINGS = {
  redacted: "values masked",
  notNeeded: "own pending items closed as not_needed",
  linkWarnings: "links not written; compare the Session's links in work_get_session",
  knowledgeWarnings: "Knowledge ids not recorded; compare in work_get_session",
  timestampWarnings: "times not applied; compare startedAt and completedAt in work_get_session",
  changeStatusMissing: "changed files without a status; see change_status_missing",
  serverObservedChanges: "statuses the server added from Git",
  baselineExcluded: "baseline paths left out",
  baselineReattributed: "baseline paths kept because you edited them again",
  privateTagsUnclosed: "opening <private> tags saved as text (private-content guide)",
  privateTagsStray: "closing <private> tags as text",
} as const;
type CountKey = keyof typeof COUNT_MEANINGS;
const COUNT_KEYS = Object.keys(COUNT_MEANINGS) as CountKey[];

/** What to do about a `git.commitSha` the server could not resolve: one text for the three codes, which name why. */
const COMMIT_ACTION = "git.commitSha did not name one commit here: send the full id or omit it";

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
    multiple_worktrees: "other worktrees, yours unconfirmed; a followed worktree: finalize from its folder",
    unreadable: "checkout or HEAD not proven",
  },
} as const satisfies { tool: string; send: string; causes: Record<GitOmittedCode, string> };
const GIT_OMITTED_CODES = Object.keys(GIT_OMITTED.causes) as GitOmittedCode[];

/** A rejected request wrote nothing: what to change before sending it again with the same idempotencyKey. */
const REJECTION_ACTIONS = {
  both_lists: "an id is in both outstanding-item lists: keep it in one",
  superseded_without_next_steps: "superseded ids need workSummary.nextSteps: write them or drop the ids",
  knowledge_applied_and_contradicted: "an id is in both Knowledge lists (applied, contradicted): keep it in one",
  started_after_completed: "startedAt is after completedAt: fix or omit it",
  commit_ambiguous: COMMIT_ACTION,
  commit_not_found: COMMIT_ACTION,
  commit_unresolvable: COMMIT_ACTION,
} as const satisfies Record<FinalizeRejectionCode, string>;
const REJECTION_CODES = Object.keys(REJECTION_ACTIONS) as FinalizeRejectionCode[];
/** Why a private selection was refused (the private-content guide says what each asks for): the write stored nothing. */
const PRIVATE_SELECTION_REASONS = [
  "stale_version",
  "not_a_block",
  "field_not_written",
  "version_required",
] as const satisfies readonly PrivateSelectionRejectedResult["reason"][];
const REJECTION_FIELDS = [
  "supersededOutstandingItemIds",
  "contradictedKnowledgeIds",
  "startedAt",
  "git.commitSha",
] as const;

/**
 * Why the store left an outstanding item you named unchanged (the item stays as it was). both_lists and no_next_steps
 * never reach a finalized receipt: finalize rejects those requests before writing (REJECTION_ACTIONS), so the table is
 * total over every code a finalized result can carry.
 */
type UnresolvedCode = Exclude<OutstandingItemRejectionCode, "both_lists" | "no_next_steps">;
const LEAVE_IT = "another project's, closed, voided or later item: nothing to do";
const UNRESOLVED_ACTIONS = {
  not_found: "not in this project (index: its place in your list): see work_list_outstanding_items",
  other_project: LEAVE_IT,
  not_pending: LEAVE_IT,
  source_voided: LEAVE_IT,
  held_by_cleanup:
    "a cleanup request holds it (requestId): answer via work_submit_outstanding_cleanup_proposals or ask the user to cancel it",
  not_earlier: LEAVE_IT,
} as const satisfies Record<UnresolvedCode, string>;
const UNRESOLVED_CODE_LIST = Object.keys(UNRESOLVED_ACTIONS) as Array<keyof typeof UNRESOLVED_ACTIONS>;

const SERVER: Shape = {
  restartRequired: BOOL,
  monitoringAvailable: BOOL,
  updateAvailable: BOOL,
  launcher: { version: COUNT, restartRequired: BOOL },
};

/** The keys every list may hold beside its items. */
const LIST: Shape = { omitted: COUNT, partial: TRUE };

const FINALIZED: Shape = {
  outcome: oneOf("finalized"),
  duplicate: BOOL,
  position: oneOf("main", "linked", "none"),
  gitOmitted: oneOf(...GIT_OMITTED_CODES),
  session: {
    id: ID,
    idOmitted: oneOf("too_wide"),
    // Only for a folder that is not registered itself: which project the record went to.
    projectId: PROJECT_ID,
    executionStatus: oneOf(...EXECUTION_STATUSES),
    completedAt: INSTANT,
    updatedAt: INSTANT,
    writeRevision: REVISION,
    startedAt: INSTANT,
    startedAtSource: oneOf("events", "server_observed"),
    verificationStatus: oneOf(...VERIFICATION_STATUSES),
    changedFilesCount: COUNT,
    changedFilesDiffer: TRUE,
    checkout: oneOf("main", "linked", "unknown"),
    elsewhere: TRUE,
    commitSha: OID,
    voidedAt: INSTANT,
  },
  next: subsetOf(...NEXT_CODES),
  counts: Object.fromEntries(COUNT_KEYS.map((key) => [key, COUNT])),
  server: SERVER,
  // Lists: the skeleton of each is part of the fixed bound, the items are not.
  unresolved: LIST,
  nextStepsFlags: LIST,
  continued: LIST,
  related: LIST,
  knowledgeToReview: LIST,
  unreportedKnowledge: LIST,
};

const SHAPES = {
  finalized: FINALIZED,
  skipped: {
    outcome: oneOf("skipped"),
    projectStatus: oneOf("tracked", "paused", "ignored", "unregistered"),
    matchingProjects: COUNT,
    cause: oneOf("ambiguous_checkout", "worktree_not_followed", "project_changed"),
    server: SERVER,
  },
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
    cause: oneOf("content_differs", "unconfirmed", "key_held_elsewhere"),
    sessionId: ID,
    sessionIdOmitted: oneOf("too_wide"),
    suggestedTool: oneOf("work_update_session_summary"),
    server: SERVER,
  },
  rejected: {
    outcome: oneOf("rejected"),
    code: oneOf(...REJECTION_CODES),
    field: oneOf(...REJECTION_FIELDS),
    ids: COUNT,
    server: SERVER,
  },
} as const satisfies Record<FinalizeResult["outcome"], Shape>;

/**
 * What structuredContent holds beside the receipt (`buildSessionStructuredContent`, kept for clients that read them):
 * `sessionId`, `executionStatus`, `changedFilesCount`, `verification`. Their widest JSON text, separators included.
 */
const STRUCTURED_EXTRA =
  `,"sessionId":`.length +
  ID.width +
  `,"executionStatus":"completed"`.length +
  `,"changedFilesCount":`.length +
  COUNT.width +
  `,"verification":{"status":""}`.length +
  Math.max(...VERIFICATION_STATUSES.map((status) => status.length));

const NEXT_STEP_CATEGORIES = [
  "uncommitted",
  "not_pushed",
  "pending_merge",
  "ci_running",
  "phase_not_started",
  "scope_exclusion",
  "unverified_platform",
  "deferred_to_user",
] as const satisfies readonly TransientNextStepCategory[];

/** The widest item of each list (JSON text). */
const ITEMS = {
  unresolved: {
    id: ID,
    index: COUNT,
    list: oneOf("resolved", "superseded"),
    code: oneOf(...UNRESOLVED_CODE_LIST),
    requestId: ID,
  },
  nextStepsFlags: { index: COUNT, category: oneOf(...NEXT_STEP_CATEGORIES) },
  continued: { id: ID, sourceSessionId: ID, possiblyDone: TRUE, possibleDuplicateOf: COUNT },
  related: { id: ID, sourceSessionId: ID, possiblyDone: TRUE, possibleDuplicateOf: COUNT },
  knowledgeToReview: { id: ID },
  unreportedKnowledge: { id: ID },
} as const satisfies Record<string, Shape>;
type ListKey = keyof typeof ITEMS;

/**
 * @internal test-only: the two static bounds. `fixed[o]` is the widest receipt of outcome `o` with every list empty,
 * `structuredExtra` what structuredContent adds. The limit holds for every receipt iff every fixed bound plus
 * `structuredExtra` is within it.
 */
export const FINALIZE_RECEIPT_BOUNDS = {
  fixed: Object.fromEntries(Object.entries(SHAPES).map(([outcome, shape]) => [outcome, boundOf(shape)])) as Record<
    FinalizeResult["outcome"],
    number
  >,
  structuredExtra: STRUCTURED_EXTRA,
  item: Object.fromEntries(Object.entries(ITEMS).map(([key, shape]) => [key, boundOf(shape)])) as Record<
    ListKey,
    number
  >,
};

/**
 * The table of the tool description: one line per `next` code and per `counts` key, each with the tool to call.
 * Generated from the same tables the receipt is written from, so a code cannot exist without its line.
 */
export const FINALIZE_RECEIPT_GUIDE = [
  "Receipt `next` codes:",
  ...NEXT_CODES.map((code) => `- ${code}: ${NEXT_ACTIONS[code]}`),
  "Receipt `counts` (when above 0):",
  ...COUNT_KEYS.map((key) => `- ${key}: ${COUNT_MEANINGS[key]}`),
  `Receipt \`gitOmitted\` (no HEAD stored; send your checkout's full HEAD as ${GIT_OMITTED.send} via ${GIT_OMITTED.tool}):`,
  ...GIT_OMITTED_CODES.map((code) => `- ${code}: ${GIT_OMITTED.causes[code]}`),
  "`position`: the folder you named; `session.checkout`: the stored kind (unknown = your claim or older; name `linked:<n>`: work_get_session); `session.elsewhere`: they differ. `session.projectId`: stored here through a followed worktree.",
  "A `rejected` code (nothing was written; fix, then resend with the same idempotencyKey):",
  ...[...new Set(REJECTION_CODES.map((code) => REJECTION_ACTIONS[code]))].map(
    (action) => `- ${REJECTION_CODES.filter((code) => REJECTION_ACTIONS[code] === action).join(", ")}: ${action}`,
  ),
  "An `unresolved` item code:",
  ...[...new Set(UNRESOLVED_CODE_LIST.map((code) => UNRESOLVED_ACTIONS[code]))].map(
    (action) => `- ${UNRESOLVED_CODE_LIST.filter((code) => UNRESOLVED_ACTIONS[code] === action).join(", ")}: ${action}`,
  ),
].join("\n");

const INSTANT_FORM = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The value when it is a string whose JSON text is within `leaf`, else undefined: it is then left out, not cut. */
function within(value: unknown, leaf: Leaf): string | undefined {
  // A string's JSON text is at least its length plus the quotes, so a long one is refused without being serialized.
  if (typeof value !== "string" || value.length === 0 || value.length + 2 > leaf.width) return undefined;
  return JSON.stringify(value).length <= leaf.width ? value : undefined;
}
const instant = (value: unknown): string | undefined =>
  typeof value === "string" && INSTANT_FORM.test(value) ? value : undefined;
const count = (value: unknown): number => Math.min(Math.max(0, Math.trunc(Number(value) || 0)), MAX_COUNT);

/** A receipt under construction: every leaf goes through its shape. */
class Receipt {
  readonly value: Record<string, unknown> = {};

  constructor(private readonly shape: Shape) {}

  /**
   * Writes `value` at `path` when it is defined and within its leaf; a wider value is left out, so the bound holds for
   * any value (a receipt is built after the write is committed and must not fail). A key the shape does not name is a
   * mistake in this file and throws for every request, so no test of the tool passes with one.
   */
  put(path: string, value: string | number | boolean | readonly string[] | undefined): void {
    if (value === undefined) return;
    const keys = path.split(".");
    let shape: Leaf | Shape = this.shape;
    let target = this.value;
    for (const [index, key] of keys.entries()) {
      if (isLeaf(shape) || !(key in shape)) throw new Error(`The finalize receipt has no key ${path}.`);
      shape = shape[key]!;
      if (index < keys.length - 1) target = (target[key] ??= {}) as Record<string, unknown>;
    }
    if (!isLeaf(shape)) throw new Error(`The finalize receipt's ${path} is not a leaf.`);
    if (JSON.stringify(value).length <= shape.width) target[keys[keys.length - 1]!] = value;
  }

  server(server: FinalizeReceiptSurroundings["server"]): void {
    if (!server) return;
    this.put("server.restartRequired", server.restartRequired);
    this.put("server.monitoringAvailable", server.monitoringAvailable);
    this.put("server.updateAvailable", server.updateAvailable);
    if (server.launcher) {
      this.put("server.launcher.version", count(server.launcher.version));
      this.put("server.launcher.restartRequired", server.launcher.restartRequired);
    }
  }
}

type Candidate = Record<string, string | number | true | undefined>;

/**
 * Fills the lists from what the limit leaves. Lists in the order given, each list's candidates in the order the store
 * ranked them; a candidate is priced once (the length of its JSON text and a separator) and a list takes its longest
 * affordable prefix, the rest counted in `omitted`. One pass: O(k + L) for k candidates of L characters in all.
 * Returns nothing: the lists are written into `receipt`.
 */
function fill(
  receipt: Record<string, unknown>,
  left: number,
  lists: ReadonlyArray<{ key: ListKey; candidates: readonly Candidate[]; uncounted?: number; partial?: boolean }>,
): void {
  // A list that will be written takes its frame first, `,"key":{"items":[],"omitted":N,"partial":true}` at its
  // widest, so the items of an earlier list never take a later list's room to say what it left out.
  const active = lists.filter(({ candidates, uncounted = 0, partial }) => candidates.length + uncounted > 0 || partial);
  let room =
    left -
    active.reduce((sum, { key }) => sum + JSON.stringify(key).length + 2 + `{"items":[],}`.length + boundOf(LIST), 0);
  for (const { key, candidates, uncounted = 0, partial } of active) {
    const items: Candidate[] = [];
    for (const candidate of candidates) {
      const cost = JSON.stringify(candidate).length + 1;
      if (cost > room) break;
      room -= cost;
      items.push(candidate);
    }
    const omitted = candidates.length - items.length + uncounted;
    if (items.length === 0 && omitted === 0 && !partial) continue;
    receipt[key] = {
      ...(items.length > 0 ? { items } : {}),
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
function positionsOf(values: readonly string[] | undefined): Map<string, number> {
  const positions = new Map<string, number>();
  for (const [index, value] of (values ?? []).entries()) if (!positions.has(value)) positions.set(value, index);
  return positions;
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function finalizedReceipt(
  input: FinalizeReceiptRequest,
  result: FinalizedResult,
  around: FinalizeReceiptSurroundings,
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
  receipt.put("session.verificationStatus", session.verification?.status);
  // changedFilesCount = |persisted|; changedFilesDiffer ⟺ ¬Equal(submitted, persisted), in order, O(k).
  receipt.put("session.changedFilesCount", count(session.changedFiles.length));
  if (input.changedFiles && !sameList(input.changedFiles, session.changedFiles)) {
    receipt.put("session.changedFilesDiffer", true);
  }
  // Where the record's Git facts were observed, as a kind: the name of a worktree is one read away (work_get_session).
  receipt.put("position", result.position);
  receipt.put("gitOmitted", result.duplicate ? undefined : result.gitOmitted);
  const stored = session.checkout;
  receipt.put("session.checkout", stored === undefined ? "unknown" : stored === "main" ? "main" : "linked");
  if (result.elsewhere) receipt.put("session.elsewhere", true);
  if (result.attributed) receipt.put("session.projectId", session.projectId);
  // A HEAD is shown only as a full object id of a checkout that observed it; a claim or any other text is not shown.
  if (stored !== undefined && typeof session.commitSha === "string" && isCommitSha(session.commitSha)) {
    receipt.put("session.commitSha", session.commitSha);
  }
  receipt.put("session.voidedAt", instant(session.voided?.at));

  const next: NextCode[] = [];
  // Only a start record sent is one the Agent still has to complete: a completion sent again to a record someone set back
  // to in progress is answered as it stands.
  if (inProgress && !input.completedAt && input.verification?.status === "in_progress") {
    next.push("complete_start_record");
  }
  if (!session.startedAt && !input.completedAt) next.push("started_at_missing");
  if (result.verificationFollowUp) next.push("verification_missing");
  if (result.changedFilesFollowUp) next.push("changed_files_unconfirmed");
  if (result.changedFileChangesFollowUp) next.push("change_status_missing");
  if (result.workSummaryFollowUp) next.push("summary_sections_missing");
  if (result.verificationGapsHint) {
    next.push(session.verification?.gaps?.length ? "gaps_without_next_steps" : "verification_gaps_missing");
  }
  if (result.knowledgePageMaintenanceHint) next.push("knowledge_page_maintenance");
  if (next.length > 0) receipt.put("next", next);

  const counts: Record<CountKey, unknown> = {
    redacted: result.redactions?.total,
    notNeeded: result.nextStepsRewrite?.notNeededIds.length,
    linkWarnings: result.linkWarnings?.length,
    knowledgeWarnings: result.knowledgeWarnings?.length,
    timestampWarnings: result.timestampWarnings?.length,
    changeStatusMissing: result.changedFileChangesFollowUp?.missingCount,
    serverObservedChanges: result.changedFileChangesSource?.serverObservedGit,
    baselineExcluded: result.baselineChangedFiles?.excluded,
    baselineReattributed: result.baselineChangedFiles?.reattributed,
    privateTagsUnclosed: result.privateTagWarnings?.unclosed,
    privateTagsStray: result.privateTagWarnings?.stray,
  };
  for (const key of COUNT_KEYS) if (count(counts[key]) > 0) receipt.put(`counts.${key}`, count(counts[key]));
  receipt.server(around.server);

  // An id the request named that this project does not hold is not echoed: the item says where in its list it was.
  const warnings = result.outstandingItemWarnings;
  const positions = {
    resolved: positionsOf(input.resolvedOutstandingItemIds),
    superseded: positionsOf(input.supersededOutstandingItemIds),
  };
  const unresolved: Candidate[] = [];
  for (const reason of warnings?.reasons ?? []) {
    if (reason.code === "both_lists" || reason.code === "no_next_steps") continue; // rejected before writing
    if (reason.code === "not_found" || reason.code === "other_project") {
      const index = positions[reason.list].get(reason.id);
      if (index !== undefined) unresolved.push({ list: reason.list, code: reason.code, index });
    } else if (within(reason.id, ID)) {
      unresolved.push({
        id: reason.id,
        list: reason.list,
        code: reason.code,
        ...(within(reason.requestId, ID) ? { requestId: reason.requestId } : {}),
      });
    }
  }
  // Every id the store refused is counted once: the ones that cannot be shown go to `omitted`.
  const refused = (warnings?.unresolvedIds.length ?? 0) + (warnings?.unsupersededIds?.length ?? 0);
  const ids = (values: ReadonlyArray<{ id: string }> | undefined): { candidates: Candidate[]; uncounted: number } => {
    const usable = (values ?? []).flatMap(({ id: value }) => (within(value, ID) ? [{ id: value }] : []));
    return { candidates: usable, uncounted: (values?.length ?? 0) - usable.length };
  };
  const review = ids(result.knowledgeToReview);
  const unreported = ids(result.unreportedKnowledge?.items);
  const fixed = JSON.stringify(receipt.value).length;
  fill(receipt.value, FINALIZE_RECEIPT_BUDGET - STRUCTURED_EXTRA - fixed, [
    { key: "unresolved", candidates: unresolved, uncounted: Math.max(0, refused - unresolved.length) },
    {
      key: "nextStepsFlags",
      candidates: (result.nextStepsWarnings?.items ?? []).map((item) => ({
        index: count(item.index),
        category: item.category,
      })),
    },
    { key: "continued", ...pointers(result.continuedOutstandingItems) },
    { key: "related", ...pointers(result.relatedOutstandingItems) },
    { key: "knowledgeToReview", ...review, partial: result.knowledgeToReviewTruncated === true },
    {
      key: "unreportedKnowledge",
      ...unreported,
      uncounted:
        unreported.uncounted +
        Math.max(0, count(result.unreportedKnowledge?.total) - (result.unreportedKnowledge?.items.length ?? 0)),
    },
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
  around: FinalizeReceiptSurroundings = {},
): Record<string, unknown> {
  if (result.outcome === "finalized") return finalizedReceipt(input, result, around);
  const receipt = new Receipt(SHAPES[result.outcome]);
  receipt.put("outcome", result.outcome);
  if (result.outcome === "skipped") {
    receipt.put("projectStatus", result.projectStatus);
    if (count(around.matchingProjects) > 0) receipt.put("matchingProjects", count(around.matchingProjects));
    if (result.cause) receipt.put("cause", result.cause);
  } else if (result.outcome === "idempotency_conflict") {
    // A key held by another project names no Session: nothing of that record is disclosed.
    receipt.put("cause", result.sessionId === undefined ? "key_held_elsewhere" : (result.cause ?? "content_differs"));
    if (result.sessionId !== undefined) {
      const id = within(result.sessionId, ID);
      receipt.put("sessionId", id);
      if (!id) receipt.put("sessionIdOmitted", "too_wide");
    }
    receipt.put("suggestedTool", result.suggestedTool);
  } else if (result.outcome === "private_selection_rejected") {
    // The write was refused whole; the Session's revision as it is now is what the selection is made against again.
    const id = within(result.sessionId, ID);
    receipt.put("sessionId", id);
    if (!id) receipt.put("sessionIdOmitted", "too_wide");
    receipt.put("reason", result.reason);
    if (result.currentVersion !== undefined) receipt.put("currentVersion", within(result.currentVersion, REVISION));
  } else {
    receipt.put("code", result.code);
    receipt.put("field", result.field);
    if (result.ids) receipt.put("ids", count(result.ids.length));
  }
  receipt.server(around.server);
  return receipt.value;
}

/** The update receipts' sentence for a start record (they are not under the finalize limit). */
export const IN_PROGRESS_HINT = "Start record: finalize again with the same idempotencyKey to complete it.";
