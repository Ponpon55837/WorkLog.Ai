import {
  AGENT_REVIEW_KNOWLEDGE_OUTCOMES,
  AGENT_REVIEW_PAGE_REASONS,
  AGENT_REVIEW_REQUEST_STATUSES,
  AGENT_REVIEW_RESULT_OUTCOMES,
  KNOWLEDGE_CANDIDATE_REQUEST_STATUSES,
  METADATA_BACKFILL_FAILURE_CODES,
  METADATA_BACKFILL_REQUEST_STATUSES,
  OUTSTANDING_CLEANUP_REQUEST_STATUSES,
  PENDING_REASONS,
  REFUSAL_CAUSES,
  TIMESTAMP_WARNING_CODES,
  PROJECT_STATUSES,
  type AgentReviewSubmitRejectedReason,
  type AgentReviewVerdict,
  type AgentReviewVerdictResult,
  type HandoffImportReason,
  type KnowledgeCandidate,
  type KnowledgeCandidateOverlap,
  type KnowledgeCandidateStatus,
  type PrivateTagWarnings,
  type SkippedKnowledgeCandidate,
  type UpdateKnowledgeResult,
  type MetadataBackfillApplyInput,
  type MetadataBackfillNotice,
  type MetadataBackfillRequest,
  type OutstandingCleanupEvidenceIssueCode,
  type OutstandingCleanupSubmitRejectedReason,
  type OutstandingItemList,
  type OutstandingItemRejectionCode,
  type RedactionSummary,
  type ScanCompleteness,
  type SubmitAgentReviewVerdictsInput,
  type SubmitOutstandingCleanupProposalsInput,
} from "@work-intelligence/core";
import { combineRedactionSummaries, redactText, type AgentStore } from "@work-intelligence/storage";
import { ID_RULE, isIdMiss } from "./agent-form.js";
import { GIT_OMITTED_CODES, positionsOf } from "./finalize-receipt.js";
import {
  BACKLOG,
  NOT_FOUND,
  REDACTIONS,
  SERVER,
  SKIPPED,
  SOURCES_UNREADABLE,
  answerBounds,
  notFoundReceipt,
  putBacklog,
  putRedactions,
  putServer,
  putUnresumable,
  skippedReceipt,
  sourcesUnreadableReceipt,
  storedInstant,
  unresumableOf,
  type ReceiptSurroundings,
} from "./receipt-blocks.js";
import {
  BOOL,
  COUNT,
  ID,
  INSTANT,
  Receipt,
  UNKNOWN_CODE,
  codeOf,
  count,
  everyCode,
  groupBy,
  groupsOf,
  oneOf,
  subsetOf,
  within,
  type Leaf,
  type Shape,
} from "./receipt-shape.js";
import { notesLeaf, putNotes } from "./write-notes.js";

// The receipts of the writes that take a list. Each is counts and, for what needs a look, code → positions: a position
// is the 0-based index in the list the request sent, so nothing the request holds is sent back. Only an id the server
// made is answered as an id.

type ResolveResult = ReturnType<AgentStore["resolveOutstandingItems"]>;
type CleanupResult = ReturnType<AgentStore["submitOutstandingCleanupProposals"]>;
type VerdictsResult = ReturnType<AgentStore["submitAgentReviewVerdicts"]>;
type Completion = NonNullable<Extract<VerdictsResult, { outcome: "agent_review_verdicts_submitted" }>["completion"]>;
type CandidatesResult = ReturnType<AgentStore["submitKnowledgeCandidates"]>;
type SubmittedCandidates = Extract<CandidatesResult, { outcome: "knowledge_candidates_submitted" }>;
type BackfillApplyResult = ReturnType<AgentStore["applyMetadataBackfill"]>;
type HandoffImportResult = ReturnType<AgentStore["importHandoffs"]>;

interface ResolveRequest {
  resolvedOutstandingItemIds?: readonly string[] | undefined;
  supersededOutstandingItemIds?: readonly string[] | undefined;
}

type Position = readonly [code: string, position: number];

/**
 * The most entries of each list: the first seven are the input schemas' (a test compares them), the others the store's.
 * @internal test-only
 */
export const BATCH_LIMITS = {
  outstandingItemIds: 200,
  examinedItems: 100,
  evidencePerProposal: 10,
  verdicts: 50,
  candidates: 30,
  backfillUpdates: 100,
  importPaths: 500,
  overlapsPerCandidate: 3,
  completionPages: 12,
} as const;
/** How many requests that hold items are named; a project has one open at a time. */
const HOLDING_REQUESTS = 3;

/** An index into a list of at most `max` entries. */
const position = (max: number): Leaf => ({ width: String(max - 1).length });
/** One shape under each index of a list of at most `max` entries. */
const byPosition = <Entry extends Leaf | Shape>(max: number, entry: Entry): { readonly [index: string]: Entry } =>
  Object.fromEntries(Array.from({ length: max }, (_, index) => [String(index), entry]));

const TOO_WIDE = oneOf("too_wide");

const REJECTION_CODES = everyCode<OutstandingItemRejectionCode>({
  not_found: true,
  other_project: true,
  already_completed: true,
  already_not_needed: true,
  reopened: true,
  source_voided: true,
  held_by_cleanup: true,
  not_earlier: true,
  no_next_steps: true,
  next_steps_unreadable: true,
  both_lists: true,
});

const UNCHANGED = groupsOf(
  [...REJECTION_CODES, UNKNOWN_CODE],
  position(BATCH_LIMITS.outstandingItemIds),
  BATCH_LIMITS.outstandingItemIds,
);

const SESSION_REFUSALS = everyCode<NonNullable<Extract<ResolveResult, { outcome: "skipped" }>["code"]>>({
  session_voided: true,
  session_not_finalized: true,
});

const RESOLVE_SHAPES = {
  outstanding_items_resolved: {
    outcome: oneOf("outstanding_items_resolved"),
    duplicate: BOOL,
    resolved: COUNT,
    superseded: COUNT,
    alreadyApplied: COUNT,
    unchanged: { resolvedOutstandingItemIds: UNCHANGED, supersededOutstandingItemIds: UNCHANGED },
    cleanupRequestIds: { width: 2 + HOLDING_REQUESTS * ID.width + (HOLDING_REQUESTS - 1) } as Leaf,
    cleanupRequestIdsOmitted: COUNT,
    idRule: oneOf(ID_RULE),
    server: SERVER,
  },
  not_found: NOT_FOUND,
  skipped: { ...SKIPPED, code: oneOf(...SESSION_REFUSALS) },
} as const satisfies Record<ResolveResult["outcome"], Shape>;

/** Every sent id is counted as moved or already applied, or is at its position under exactly one code. */
export function toOutstandingItemsReceipt(
  input: ResolveRequest,
  result: ResolveResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") {
    const refused = new Receipt(RESOLVE_SHAPES.skipped);
    Object.assign(refused.value, skippedReceipt(result, around));
    refused.put("code", result.code);
    return refused.value;
  }
  const receipt = new Receipt(RESOLVE_SHAPES.outstanding_items_resolved);
  const reasons = result.outstandingItemWarnings?.reasons ?? [];
  const applied = result.alreadyAppliedIds ?? [];
  const unchanged = (list: OutstandingItemList, moved: readonly string[]) => {
    const done = new Set([...moved, ...applied]);
    const codes = new Map(reasons.filter((reason) => reason.list === list).map(({ id, code }) => [id, code]));
    return (input[list] ?? []).flatMap((id, index): Position[] =>
      done.has(id) ? [] : [[codes.get(id) ?? UNKNOWN_CODE, index]],
    );
  };
  const { resolvedOutstandingItemIds: resolved, supersededOutstandingItemIds: superseded } = result;
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate === true);
  receipt.put("resolved", count(resolved.length));
  receipt.put("superseded", count(superseded.length));
  receipt.put("alreadyApplied", count(applied.length));
  receipt.put(
    "unchanged.resolvedOutstandingItemIds",
    groupBy(UNCHANGED, unchanged("resolvedOutstandingItemIds", resolved)),
  );
  receipt.put(
    "unchanged.supersededOutstandingItemIds",
    groupBy(UNCHANGED, unchanged("supersededOutstandingItemIds", superseded)),
  );
  const holding = [...new Set(reasons.flatMap(({ requestId }) => (requestId === undefined ? [] : [requestId])))];
  const named = holding.filter((id) => within(id, ID) !== undefined).slice(0, HOLDING_REQUESTS);
  if (named.length > 0) receipt.put("cleanupRequestIds", named);
  if (holding.length > named.length) receipt.put("cleanupRequestIdsOmitted", count(holding.length - named.length));
  if (reasons.some(({ code }) => isIdMiss(code))) receipt.put("idRule", ID_RULE);
  putServer(receipt, around.server);
  return receipt.value;
}

const CLEANUP_REASONS = everyCode<OutstandingCleanupSubmitRejectedReason>({
  invalid_items: true,
  invalid_proposals: true,
  invalid_evidence: true,
  stale_proposal: true,
  already_examined: true,
  idempotency_conflict: true,
  request_closed: true,
});

const EVIDENCE_CODES = everyCode<OutstandingCleanupEvidenceIssueCode>({
  not_found_or_other_project: true,
  voided: true,
  not_finalized: true,
  not_completed: true,
  not_later_than_source: true,
  completed_in_future: true,
});

const CLEANUP_SHAPES = {
  outstanding_cleanup_proposals_submitted: {
    outcome: oneOf("outstanding_cleanup_proposals_submitted"),
    duplicate: BOOL,
    request: {
      status: oneOf(...OUTSTANDING_CLEANUP_REQUEST_STATUSES),
      itemCount: COUNT,
      examinedCount: COUNT,
      proposalCount: COUNT,
    },
    examined: COUNT,
    proposals: COUNT,
    server: SERVER,
  },
  rejected: {
    outcome: oneOf("rejected"),
    reason: oneOf(...CLEANUP_REASONS),
    positions: groupsOf(
      ["examinedItemIds", "proposals"],
      position(BATCH_LIMITS.examinedItems),
      BATCH_LIMITS.examinedItems,
    ),
    evidenceIssues: groupsOf(
      [...EVIDENCE_CODES, UNKNOWN_CODE],
      // "proposal.evidence", a string: both indexes, a dot and the quotes.
      { width: position(BATCH_LIMITS.examinedItems).width + 1 + position(BATCH_LIMITS.evidencePerProposal).width + 2 },
      BATCH_LIMITS.examinedItems * BATCH_LIMITS.evidencePerProposal,
    ),
    idRule: oneOf(ID_RULE),
    server: SERVER,
  },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<CleanupResult["outcome"], Shape>;

/** The items are read with work_get_outstanding_cleanup_context (what is left) and work_list_outstanding_items (their status). */
export function toCleanupProposalsReceipt(
  input: Pick<SubmitOutstandingCleanupProposalsInput, "examinedItemIds" | "proposals">,
  result: CleanupResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "rejected") {
    const refused = new Receipt(CLEANUP_SHAPES.rejected);
    refused.put("outcome", result.outcome);
    refused.put("reason", result.reason);
    if (result.evidenceIssues) {
      const codes = new Map<string, Map<string, string>>();
      for (const { itemId, sessionId, code } of result.evidenceIssues) {
        codes.set(itemId, (codes.get(itemId) ?? new Map<string, string>()).set(sessionId, code));
      }
      const issues = input.proposals.flatMap((proposal, index) =>
        proposal.evidenceSessionIds.flatMap((sessionId, cited): Array<readonly [string, string]> => {
          const code = codes.get(proposal.itemId)?.get(sessionId);
          return code === undefined ? [] : [[code, `${index}.${cited}`]];
        }),
      );
      refused.put("evidenceIssues", groupBy(CLEANUP_SHAPES.rejected.evidenceIssues, issues));
      if (issues.some(([code]) => isIdMiss(code))) refused.put("idRule", ID_RULE);
    } else {
      const named = new Set(result.itemIds);
      const [list, ids] =
        result.reason === "stale_proposal"
          ? (["proposals", input.proposals.map((proposal) => proposal.itemId)] as const)
          : (["examinedItemIds", input.examinedItemIds] as const);
      const positions = ids.flatMap((id, index): Position[] => (named.has(id) ? [[list, index]] : []));
      refused.put("positions", groupBy(CLEANUP_SHAPES.rejected.positions, positions));
    }
    putServer(refused, around.server);
    return refused.value;
  }
  const receipt = new Receipt(CLEANUP_SHAPES.outstanding_cleanup_proposals_submitted);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  receipt.put("request.status", result.request.status);
  receipt.put("request.itemCount", count(result.request.itemCount));
  receipt.put("request.examinedCount", count(result.request.examinedCount));
  receipt.put("request.proposalCount", count(result.request.proposalCount));
  receipt.put("examined", count(result.examinedItemIds.length));
  receipt.put("proposals", count(result.proposalIds.length));
  putServer(receipt, around.server);
  return receipt.value;
}

/** A page slug (at most 40 characters without escapes) in quotes. */
const SLUG: Leaf = { width: 42 };

const verdictGroups = (codes: readonly string[]): Leaf =>
  groupsOf(codes, position(BATCH_LIMITS.verdicts), BATCH_LIMITS.verdicts);

/** The codes a refused Knowledge write gives; its other refusals answer with a sentence, which reads as unknown. */
const KNOWLEDGE_REASONS = everyCode<
  Extract<UpdateKnowledgeResult, { outcome: "rejected" }>["reason"] | "source_voided" | "path_outside_project"
>({
  superseded_by_active: true,
  source_voided: true,
  path_outside_project: true,
  review_needed: true,
  read_again: true,
  person_only: true,
  overturned_by_person: true,
});

const VERDICT_REFUSALS = everyCode<AgentReviewSubmitRejectedReason>({
  idempotency_conflict: true,
  request_not_open: true,
  index_behind: true,
});

const VERDICT_SHAPES = {
  agent_review_verdicts_submitted: {
    outcome: oneOf("agent_review_verdicts_submitted"),
    duplicate: BOOL,
    request: {
      status: oneOf(...AGENT_REVIEW_REQUEST_STATUSES),
      itemCount: COUNT,
      appliedCount: COUNT,
      skippedCount: COUNT,
      openCount: COUNT,
      omittedCount: COUNT,
    },
    results: verdictGroups([...AGENT_REVIEW_RESULT_OUTCOMES, UNKNOWN_CODE]),
    unreadable: subsetOf("results"),
    knowledgeIds: byPosition(BATCH_LIMITS.verdicts, ID),
    knowledgeIdsOmitted: COUNT,
    knowledgeOutcome: verdictGroups([...AGENT_REVIEW_KNOWLEDGE_OUTCOMES, UNKNOWN_CODE]),
    knowledgeReason: verdictGroups([...KNOWLEDGE_REASONS, UNKNOWN_CODE]),
    warnings: verdictGroups(["convention_withdrawn"]),
    completion: {
      // A page is at most once under each code.
      knowledgePages: groupsOf(
        [...AGENT_REVIEW_PAGE_REASONS, UNKNOWN_CODE],
        SLUG,
        BATCH_LIMITS.completionPages * (AGENT_REVIEW_PAGE_REASONS.length + 1),
      ),
      // null: not known.
      total: COUNT,
      morePagesWaiting: COUNT,
      unreadable: subsetOf("knowledgePages"),
      completeness: {
        state: oneOf("pending", "partial"),
        reason: oneOf(...PENDING_REASONS, "scan_window"),
        unresumable: unresumableOf("agentReview.completionPages"),
      },
    },
    redactions: REDACTIONS,
    idRule: oneOf(ID_RULE),
    server: SERVER,
  },
  rejected: {
    outcome: oneOf("rejected"),
    reason: oneOf(...VERDICT_REFUSALS),
    completeness: { state: oneOf("pending"), reason: oneOf(...PENDING_REASONS) },
    server: SERVER,
  },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<VerdictsResult["outcome"], Shape>;

/** What the store keeps of an item id: masked as any text of the caller. */
const verdictKey = (itemKind: string, storedId: string): string => `${itemKind}\n${storedId}`;

/**
 * The verdicts in the request's order, each with its stored result. The key and payload hash are blind to the order, so
 * a replay may send another one than the results are stored in; ids masked to one text are taken in turn.
 */
function matchVerdicts(
  verdicts: readonly AgentReviewVerdict[],
  results: readonly AgentReviewVerdictResult[],
): Array<{ verdict: AgentReviewVerdict; result: AgentReviewVerdictResult | undefined }> {
  const stored = new Map<string, AgentReviewVerdictResult[]>();
  for (const result of [...results].reverse()) {
    const key = verdictKey(result.itemKind, result.itemId);
    stored.set(key, [...(stored.get(key) ?? []), result]);
  }
  return verdicts.map((verdict) => ({
    verdict,
    result: stored.get(verdictKey(verdict.itemKind, redactText(verdict.itemId).value))?.pop(),
  }));
}

/** The listed pages and `morePagesWaiting` make up the total; while that is not known, only what was left out here. */
function putCompletion(
  receipt: Receipt<typeof VERDICT_SHAPES.agent_review_verdicts_submitted>,
  { knowledgePages: pages, total, completeness, unreadable }: Completion,
): void {
  const leaf = VERDICT_SHAPES.agent_review_verdicts_submitted.completion.knowledgePages;
  const listed = pages.filter(({ slug }) => within(slug, SLUG)).slice(0, BATCH_LIMITS.completionPages);
  const byReason = listed.flatMap(({ slug, reasons }) =>
    [...new Set(reasons.length > 0 ? reasons.map((reason) => codeOf(leaf, reason)) : [UNKNOWN_CODE])].map(
      (reason) => [reason, slug] as const,
    ),
  );
  receipt.put("completion.knowledgePages", groupBy(leaf, byReason) ?? {});
  receipt.put("completion.total", total === null ? null : count(total));
  const omitted = (total ?? pages.length) - listed.length;
  if (omitted > 0) receipt.put("completion.morePagesWaiting", count(omitted));
  if (unreadable) receipt.put("completion.unreadable", unreadable);
  if (!completeness || completeness.state === "complete") return;
  receipt.put("completion.completeness.state", completeness.state);
  receipt.put("completion.completeness.reason", completeness.reason);
  if (completeness.unresumable) putUnresumable(receipt, "completion.completeness", completeness.unresumable);
}

/** Items are read with work_get_agent_review_context, Knowledge and pages with their own reads. */
export function toAgentReviewVerdictsReceipt(
  input: Pick<SubmitAgentReviewVerdictsInput, "verdicts">,
  result: VerdictsResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "rejected") {
    const refused = new Receipt(VERDICT_SHAPES.rejected);
    refused.put("outcome", result.outcome);
    refused.put("reason", result.reason);
    if (result.completeness) {
      refused.put("completeness.state", result.completeness.state);
      refused.put("completeness.reason", result.completeness.reason);
    }
    putServer(refused, around.server);
    return refused.value;
  }
  const shape = VERDICT_SHAPES.agent_review_verdicts_submitted;
  const receipt = new Receipt(shape);
  const matched = matchVerdicts(input.verdicts, result.results);
  const positions = (codeAt: (result: AgentReviewVerdictResult | undefined) => string | undefined): Position[] =>
    matched.flatMap((entry, index): Position[] => {
      const code = codeAt(entry.result);
      return code ? [[code, index]] : [];
    });
  const outcomes = positions((entry) => entry?.outcome ?? UNKNOWN_CODE);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  receipt.put("request.status", result.request.status);
  receipt.put("request.itemCount", count(result.request.itemCount));
  receipt.put("request.appliedCount", count(result.request.appliedCount));
  receipt.put("request.skippedCount", count(result.request.skippedCount));
  receipt.put("request.openCount", count(result.request.openCount));
  receipt.put("request.omittedCount", count(result.request.omittedCount));
  // Of a submission sent again whose stored results nobody can read, no verdict has an outcome to tell.
  if (result.unreadable) receipt.put("unreadable", result.unreadable);
  else receipt.put("results", groupBy(shape.results, outcomes));
  let idsOmitted = 0;
  matched.forEach(({ result: entry }, index) => {
    if (!entry?.knowledgeId) return;
    const id = within(entry.knowledgeId, ID);
    if (id) receipt.put(`knowledgeIds.${index}`, id);
    else idsOmitted += 1;
  });
  if (idsOmitted > 0) receipt.put("knowledgeIdsOmitted", idsOmitted);
  receipt.put(
    "knowledgeOutcome",
    groupBy(
      shape.knowledgeOutcome,
      positions((entry) => entry?.knowledgeOutcome),
    ),
  );
  receipt.put(
    "knowledgeReason",
    groupBy(
      shape.knowledgeReason,
      positions((entry) => entry?.knowledgeReason),
    ),
  );
  receipt.put(
    "warnings",
    groupBy(
      shape.warnings,
      positions((entry) => (entry?.conventionWithdrawn ? "convention_withdrawn" : undefined)),
    ),
  );
  if (result.completion) putCompletion(receipt, result.completion);
  // The store counts while it writes and keeps no count, so a replay has none.
  putRedactions(receipt, result.redactions);
  if (!result.unreadable && outcomes.some(([code]) => isIdMiss(code))) receipt.put("idRule", ID_RULE);
  putServer(receipt, around.server);
  return receipt.value;
}

const OVERLAP = {
  relation: oneOf(
    ...everyCode<KnowledgeCandidateOverlap["relation"]>({
      possible_duplicate: true,
      overlaps_archived: true,
      overlaps_rejected: true,
    }),
  ),
  type: oneOf(...everyCode<KnowledgeCandidateOverlap["type"]>({ knowledge: true, candidate: true })),
  id: ID,
  idOmitted: TOO_WIDE,
  status: oneOf(
    ...everyCode<KnowledgeCandidateOverlap["status"]>({
      active: true,
      archived: true,
      proposed: true,
      rejected: true,
    }),
  ),
  // 0 to 1 in hundredths.
  score: { width: 4 } as Leaf,
} as const satisfies Shape;

const CANDIDATE = {
  id: ID,
  idOmitted: TOO_WIDE,
  status: oneOf(...everyCode<KnowledgeCandidateStatus>({ proposed: true, accepted: true, rejected: true })),
  overlaps: byPosition(BATCH_LIMITS.overlapsPerCandidate, OVERLAP),
} as const satisfies Shape;

const CANDIDATE_REFUSALS = everyCode<Extract<CandidatesResult, { outcome: "invalid_candidates" }>["code"]>({
  source_not_in_request: true,
});

const CANDIDATE_SHAPES = {
  knowledge_candidates_submitted: {
    outcome: oneOf("knowledge_candidates_submitted"),
    duplicate: BOOL,
    request: {
      status: oneOf(...KNOWLEDGE_CANDIDATE_REQUEST_STATUSES),
      candidateCount: COUNT,
      unreadable: subsetOf("sourceSessionIds"),
    },
    candidates: byPosition(BATCH_LIMITS.candidates, CANDIDATE),
    skippedCandidates: groupsOf(
      everyCode<SkippedKnowledgeCandidate["outcome"]>({ skipped_source_voided: true }),
      position(BATCH_LIMITS.candidates),
      BATCH_LIMITS.candidates,
    ),
    overlapsOmitted: COUNT,
    completeness: {
      state: oneOf(...everyCode<Exclude<ScanCompleteness["state"], "complete">>({ partial: true, pending: true })),
      reason: oneOf(
        ...everyCode<Extract<ScanCompleteness, { state: "partial" }>["reason"]>({
          scan_window: true,
          work_budget: true,
        }),
      ),
      unresumable: unresumableOf("candidates.overlap"),
    },
    redactions: REDACTIONS,
    next: {
      requestId: ID,
      requestIdOmitted: TOO_WIDE,
      sourceSessions: COUNT,
      unreadable: subsetOf("sourceSessionIds"),
      remaining: BACKLOG,
    },
    server: SERVER,
  },
  invalid_candidates: {
    outcome: oneOf("invalid_candidates"),
    candidates: groupsOf(
      [...CANDIDATE_REFUSALS, UNKNOWN_CODE],
      position(BATCH_LIMITS.candidates),
      BATCH_LIMITS.candidates,
    ),
    idRule: oneOf(ID_RULE),
    server: SERVER,
  },
  request_not_open: {
    outcome: oneOf("request_not_open"),
    request: { status: oneOf(...KNOWLEDGE_CANDIDATE_REQUEST_STATUSES) },
    server: SERVER,
  },
  stored_value_unreadable: SOURCES_UNREADABLE,
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<CandidatesResult["outcome"], Shape>;

type SubmittedReceipt = Receipt<typeof CANDIDATE_SHAPES.knowledge_candidates_submitted>;

/** One stored candidate at its position in the request; returns how many overlaps were not written. */
function putCandidate(receipt: SubmittedReceipt, index: number, candidate: KnowledgeCandidate): number {
  const id = within(candidate.id, ID);
  receipt.put(`candidates.${index}.id`, id);
  if (!id) receipt.put(`candidates.${index}.idOmitted`, "too_wide");
  receipt.put(`candidates.${index}.status`, candidate.status);
  const overlaps = candidate.overlaps ?? [];
  overlaps.slice(0, BATCH_LIMITS.overlapsPerCandidate).forEach((overlap, place) => {
    const at = `candidates.${index}.overlaps.${place}` as const;
    const overlapped = within(overlap.id, ID);
    receipt.put(`${at}.relation`, overlap.relation);
    receipt.put(`${at}.type`, overlap.type);
    receipt.put(`${at}.id`, overlapped);
    if (!overlapped) receipt.put(`${at}.idOmitted`, "too_wide");
    receipt.put(`${at}.status`, overlap.status);
    receipt.put(`${at}.score`, Math.round(overlap.score * 100) / 100);
  });
  return Math.max(0, overlaps.length - BATCH_LIMITS.overlapsPerCandidate);
}

/** The next request of a run, and what is left after it. */
function putNextRequest(receipt: SubmittedReceipt, next: NonNullable<SubmittedCandidates["next"]>): void {
  const requestId = within(next.requestId, ID);
  receipt.put("next.requestId", requestId);
  if (!requestId) receipt.put("next.requestIdOmitted", "too_wide");
  if (next.sourceSessions === undefined) receipt.put("next.unreadable", ["sourceSessionIds"]);
  else receipt.put("next.sourceSessions", count(next.sourceSessions));
  putBacklog(receipt, "next.remaining", next.remaining);
}

/** No title: overlapped Knowledge is read with work_get_knowledge_history, candidate titles are in the next context's existingKnowledge. */
export function toKnowledgeCandidatesReceipt(
  result: CandidatesResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "stored_value_unreadable") return sourcesUnreadableReceipt(result, around);
  if (result.outcome === "request_not_open") {
    const refused = new Receipt(CANDIDATE_SHAPES.request_not_open);
    refused.put("outcome", result.outcome);
    refused.put("request.status", result.request.status);
    putServer(refused, around.server);
    return refused.value;
  }
  if (result.outcome === "invalid_candidates") {
    const refused = new Receipt(CANDIDATE_SHAPES.invalid_candidates);
    refused.put("outcome", result.outcome);
    const positions = result.candidateIndexes.map((index): Position => [result.code, index]);
    refused.put("candidates", groupBy(CANDIDATE_SHAPES.invalid_candidates.candidates, positions));
    if (isIdMiss(result.code)) refused.put("idRule", ID_RULE);
    putServer(refused, around.server);
    return refused.value;
  }
  const receipt = new Receipt(CANDIDATE_SHAPES.knowledge_candidates_submitted);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate === true);
  receipt.put("request.status", result.request.status);
  receipt.put("request.candidateCount", count(result.request.candidateCount));
  receipt.put("request.unreadable", result.request.unreadable);
  let overlapsOmitted = 0;
  const skipped = result.skippedCandidates ?? [];
  const skippedAt = new Set(skipped.map(({ candidateIndex }) => candidateIndex));
  // The stored candidates are the sent ones without the skipped ones, in order.
  let sent = 0;
  for (const candidate of result.candidates) {
    while (skippedAt.has(sent)) sent += 1;
    overlapsOmitted += putCandidate(receipt, sent, candidate);
    sent += 1;
  }
  receipt.put(
    "skippedCandidates",
    groupBy(
      CANDIDATE_SHAPES.knowledge_candidates_submitted.skippedCandidates,
      skipped.map(({ outcome, candidateIndex }): Position => [outcome, candidateIndex]),
    ),
  );
  if (overlapsOmitted > 0) receipt.put("overlapsOmitted", count(overlapsOmitted));
  const { completeness, next } = result;
  if (completeness.state !== "complete") {
    receipt.put("completeness.state", completeness.state);
    if (completeness.state === "partial") {
      receipt.put("completeness.reason", completeness.reason);
      if (completeness.unresumable) putUnresumable(receipt, "completeness", completeness.unresumable);
    }
  }
  putRedactions(receipt, result.redactions);
  if (next) putNextRequest(receipt, next);
  putServer(receipt, around.server);
  return receipt.value;
}

const UPDATE_POSITION = position(BATCH_LIMITS.backfillUpdates);
/** An update under one code of these, or under several of them. */
const oneUpdate = (codes: readonly string[]): Leaf => groupsOf(codes, UPDATE_POSITION, BATCH_LIMITS.backfillUpdates);
const eachUpdate = (codes: readonly string[]): Leaf =>
  groupsOf(codes, UPDATE_POSITION, codes.length * BATCH_LIMITS.backfillUpdates);

const PRIVATE_TAG_COUNTS = everyCode<Exclude<keyof PrivateTagWarnings, "fields" | "message">>({
  unclosed: true,
  stray: true,
});
const FOLLOW_UP = "change_status_missing";

/**
 * Every key of a notice is written from, restated by another key, or cannot occur in a batch; a key added to a single
 * update's result fails to compile here until it is one of the three.
 *
 * @internal test-only
 */
export const NOTICE_KEYS = {
  sessionId: "written",
  timestampWarningCodes: "written",
  gitOmitted: "written",
  privateTagWarnings: "written",
  changedFileChangesFollowUp: "written",
  redactions: "written",
  replaced: "written",
  conventionsWithdrawn: "written",
  // The sentences of timestampWarningCodes.
  timestampWarnings: "restated",
  // An update of a batch takes no appliedKnowledgeIds or contradictedKnowledgeIds, so it takes back no report.
  conventionsStillWithdrawn: "unreachable",
  knowledgeWarningItems: "unreachable",
  knowledgeFeedback: "unreachable",
} as const satisfies Record<keyof MetadataBackfillNotice, "written" | "restated" | "unreachable">;

const BACKFILL_REQUEST_AFTER = {
  id: ID,
  idOmitted: TOO_WIDE,
  status: oneOf(...METADATA_BACKFILL_REQUEST_STATUSES),
  completedAt: INSTANT,
  unreadable: subsetOf("sourceSessionIds"),
} as const satisfies Shape;

const BACKFILL_SHAPES = {
  backfill_applied: {
    outcome: oneOf("backfill_applied"),
    requested: COUNT,
    updated: COUNT,
    failures: oneUpdate([...METADATA_BACKFILL_FAILURE_CODES, UNKNOWN_CODE]),
    // The cause of a refusal where the store gives one, else the project's status.
    skipped: oneUpdate([...REFUSAL_CAUSES, ...PROJECT_STATUSES, UNKNOWN_CODE]),
    timestampWarnings: eachUpdate(TIMESTAMP_WARNING_CODES),
    gitOmitted: oneUpdate([...GIT_OMITTED_CODES, UNKNOWN_CODE]),
    privateTagWarnings: eachUpdate(PRIVATE_TAG_COUNTS),
    changedFileChangesFollowUp: oneUpdate([FOLLOW_UP]),
    // The one text field an update of a batch writes.
    replaced: oneUpdate(["verification"]),
    notes: notesLeaf(["text_replaced", "convention_withdrawn", "voided"]),
    redactions: REDACTIONS,
    request: BACKFILL_REQUEST_AFTER,
    remaining: COUNT,
    remainingReadWith: oneOf("work_get_metadata_backfill_context"),
    notCollected: COUNT,
    server: SERVER,
  },
  metadata_backfill_request_not_ready: {
    outcome: oneOf("metadata_backfill_request_not_ready"),
    request: BACKFILL_REQUEST_AFTER,
    server: SERVER,
  },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<BackfillApplyResult["outcome"], Shape>;

function putRequestAfter(
  receipt: Pick<Receipt<{ readonly request: typeof BACKFILL_REQUEST_AFTER }>, "put">,
  request: MetadataBackfillRequest,
): void {
  const id = within(request.id, ID);
  receipt.put("request.id", id);
  if (!id) receipt.put("request.idOmitted", "too_wide");
  receipt.put("request.status", request.status);
  receipt.put("request.completedAt", storedInstant(request.completedAt));
  if (request.unreadable) receipt.put("request.unreadable", request.unreadable);
}

/** The answer to a batch whose request takes no updates now: what the request is, and none of the updates. */
function requestNotReadyReceipt(
  result: Extract<BackfillApplyResult, { outcome: "metadata_backfill_request_not_ready" }>,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(BACKFILL_SHAPES.metadata_backfill_request_not_ready);
  receipt.put("outcome", result.outcome);
  putRequestAfter(receipt, result.request);
  putServer(receipt, around.server);
  return receipt.value;
}

/**
 * Each position of `updates` is counted in `updated` or is under one code of `failures` or `skipped`. The first place of
 * a Session takes what the store answered of it and every later one is a duplicate, as the store takes them. What an
 * updated Session's result said is by code → position. Sessions are read with work_get_session, the gaps left with
 * work_get_metadata_backfill_context. O(n) for n updates.
 */
export function toBackfillApplyReceipt(
  input: Pick<MetadataBackfillApplyInput, "updates">,
  result: BackfillApplyResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "metadata_backfill_request_not_ready") return requestNotReadyReceipt(result, around);
  const shape = BACKFILL_SHAPES.backfill_applied;
  const receipt = new Receipt(shape);
  const sessionIds = input.updates.map((update) => update.sessionId);
  const first = positionsOf(sessionIds);
  const failed = new Map(
    result.failures.flatMap(({ sessionId, code }) =>
      code === "duplicate_session" ? [] : [[sessionId, code] as const],
    ),
  );
  const refused = new Map(
    result.skipped.map(({ sessionId, projectStatus, cause }) => [sessionId, cause ?? projectStatus]),
  );
  const said = new Map(result.notices.map((notice) => [notice.sessionId, notice]));
  const failures: Position[] = [];
  const skipped: Position[] = [];
  const times: Position[] = [];
  const git: Position[] = [];
  const tags: Position[] = [];
  const followUps: Position[] = [];
  const replaced: Position[] = [];
  sessionIds.forEach((sessionId, index) => {
    if (first.get(sessionId) !== index) return void failures.push(["duplicate_session", index]);
    const code = failed.get(sessionId);
    if (code !== undefined) return void failures.push([code, index]);
    const why = refused.get(sessionId);
    if (why !== undefined) return void skipped.push([why, index]);
    const notice = said.get(sessionId);
    if (!notice) return;
    for (const warning of new Set(notice.timestampWarningCodes)) times.push([warning, index]);
    if (notice.gitOmitted) git.push([notice.gitOmitted, index]);
    for (const kind of PRIVATE_TAG_COUNTS) {
      if (count(notice.privateTagWarnings?.[kind]) > 0) tags.push([kind, index]);
    }
    if (notice.changedFileChangesFollowUp) followUps.push([FOLLOW_UP, index]);
    for (const { field } of notice.replaced ?? []) replaced.push([field, index]);
  });
  receipt.put("outcome", result.outcome);
  receipt.put("requested", count(result.requestedCount));
  receipt.put("updated", count(result.updated.length));
  receipt.put("failures", groupBy(shape.failures, failures));
  receipt.put("skipped", groupBy(shape.skipped, skipped));
  receipt.put("timestampWarnings", groupBy(shape.timestampWarnings, times));
  receipt.put("gitOmitted", groupBy(shape.gitOmitted, git));
  receipt.put("privateTagWarnings", groupBy(shape.privateTagWarnings, tags));
  receipt.put("changedFileChangesFollowUp", groupBy(shape.changedFileChangesFollowUp, followUps));
  receipt.put("replaced", groupBy(shape.replaced, replaced));
  putNotes(receipt, {
    replaced: result.notices.flatMap((notice) => notice.replaced ?? []),
    // A moved completion can bring back a contradiction (one Knowledge is withdrawn once).
    conventionsWithdrawn: result.notices.flatMap((notice) => notice.conventionsWithdrawn ?? []),
    voided: result.updated.some((session) => session.voided),
  });
  putRedactions(receipt, totalRedactions(result.notices));
  if (result.request) putRequestAfter(receipt, result.request);
  if (result.remainingItems) {
    receipt.put("remaining", count(result.remainingItems.length));
    receipt.put("remainingReadWith", "work_get_metadata_backfill_context");
  }
  if (result.notCollected !== undefined) receipt.put("notCollected", count(result.notCollected));
  putServer(receipt, around.server);
  return receipt.value;
}

/** The masked counts of every update together; undefined when none masked a value. */
function totalRedactions(notices: ReadonlyArray<{ redactions?: RedactionSummary }>): RedactionSummary | undefined {
  let total: RedactionSummary | undefined;
  for (const { redactions } of notices) {
    if (redactions) total = combineRedactionSummaries(total ?? { total: 0, byKind: {} }, redactions);
  }
  return total;
}

/** Which of the receipt's lists each reason of the store is read under; a new reason fails to compile until placed. */
const HANDOFF_REASONS = {
  excluded_by_user: "skipped",
  blocked: "skipped",
  pending: "skipped",
  planning_only: "skipped",
  no_explicit_completion: "skipped",
  invalid_date: "skipped",
  already_imported: "skipped",
  changed_since_import: "skipped",
  record_deleted: "skipped",
  unreadable: "skipped",
  not_regular_file: "skipped",
  // The preview names no such file: run it again.
  invalid_path: "not_found",
  source_not_found: "not_found",
  import_failed: "failed",
} as const satisfies Record<HandoffImportReason, "skipped" | "not_found" | "failed">;

const HANDOFF_FAILURES = everyCode<Exclude<(typeof HANDOFF_REASONS)[HandoffImportReason], "skipped">>({
  not_found: true,
  failed: true,
});

/** The reasons a file of the preview is left unimported for. @internal test-only */
export const HANDOFF_SKIP_CODES = Object.entries(HANDOFF_REASONS).flatMap(([reason, list]) =>
  list === "skipped" ? [reason] : [],
);

/** How many Session ids each list names; the others are counted and found with work_list_sessions. */
const IMPORT_SESSION_IDS = 100;
const SESSION_IDS: Leaf = { width: 2 + IMPORT_SESSION_IDS * ID.width + (IMPORT_SESSION_IDS - 1) };
const PATH_POSITION = position(BATCH_LIMITS.importPaths);
const eachPath = (codes: readonly string[]): Leaf => groupsOf(codes, PATH_POSITION, BATCH_LIMITS.importPaths);

const HANDOFF_SHAPES = {
  imported: {
    outcome: oneOf("imported"),
    selected: COUNT,
    imported: COUNT,
    sessionIds: SESSION_IDS,
    sessionIdsOmitted: COUNT,
    skipped: eachPath([...HANDOFF_SKIP_CODES, UNKNOWN_CODE]),
    existingSessionIds: SESSION_IDS,
    existingSessionIdsOmitted: COUNT,
    failures: eachPath(HANDOFF_FAILURES),
    server: SERVER,
  },
  skipped: SKIPPED,
} as const satisfies Record<HandoffImportResult["outcome"], Shape>;

/** The ids a list names: the first that fit their width, at most `IMPORT_SESSION_IDS`. */
function namedIds(ids: readonly string[]): { named: string[]; omitted: number } {
  const named = ids.filter((id) => within(id, ID) !== undefined).slice(0, IMPORT_SESSION_IDS);
  return { named, omitted: ids.length - named.length };
}

/**
 * Each place of `sourcePaths` is counted in `imported` or is under one code of `skipped` or `failures`. Why a file is
 * left out is read with work_preview_handoff_import; the Sessions with work_list_sessions. O(n) for n places.
 */
export function toHandoffImportReceipt(
  result: HandoffImportResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  const shape = HANDOFF_SHAPES.imported;
  const receipt = new Receipt(shape);
  const { positions } = result;
  const skipped = result.skipped.flatMap(({ reason }, index) =>
    positions.skipped[index]!.map((place): Position => [reason ?? UNKNOWN_CODE, place]),
  );
  const failures = result.failures.flatMap(({ reason }, index) => {
    const code = HANDOFF_REASONS[reason] === "not_found" ? "not_found" : "failed";
    return positions.failures[index]!.map((place): Position => [code, place]);
  });
  receipt.put("outcome", result.outcome);
  receipt.put("selected", count(result.selectedCount));
  receipt.put("imported", count(positions.imported.reduce((sum, places) => sum + places.length, 0)));
  const written = namedIds(result.imported.map((session) => session.id));
  if (written.named.length > 0) receipt.put("sessionIds", written.named);
  if (written.omitted > 0) receipt.put("sessionIdsOmitted", count(written.omitted));
  receipt.put("skipped", groupBy(shape.skipped, skipped));
  const existing = namedIds(result.skipped.flatMap((item) => item.existingSessionId ?? []));
  if (existing.named.length > 0) receipt.put("existingSessionIds", existing.named);
  if (existing.omitted > 0) receipt.put("existingSessionIdsOmitted", count(existing.omitted));
  receipt.put("failures", groupBy(shape.failures, failures));
  putServer(receipt, around.server);
  return receipt.value;
}

/** The static bound of each outcome of each operation here. @internal test-only */
export const BATCH_RECEIPT_BOUNDS = {
  work_resolve_outstanding_items: answerBounds(RESOLVE_SHAPES),
  work_submit_outstanding_cleanup_proposals: answerBounds(CLEANUP_SHAPES),
  work_submit_agent_review_verdicts: answerBounds(VERDICT_SHAPES),
  work_submit_knowledge_candidates: answerBounds(CANDIDATE_SHAPES),
  work_apply_metadata_backfill: answerBounds(BACKFILL_SHAPES),
  work_import_handoffs: answerBounds(HANDOFF_SHAPES),
};
