import type {
  FinalizedSessionResult,
  FinalizeSessionInput,
  OutstandingItemRejectionReason,
  SessionLinkRelation,
  WorkSessionRecord,
} from "@work-intelligence/core";
import type { FinalizeLogEntry, FirstWrite, RefusedItem, RefusedLink } from "./finalize-log-entry.js";
import { feedbackWarningText, type KnowledgeFeedbackResult } from "./knowledge-service.js";
import {
  finalizeItemWarnings,
  nextStepsRewrite,
  type FinalizeItemRefusals,
  type NotNeededItems,
} from "./outstanding-item-service.js";
import { LINK_REFUSALS } from "./session-links.js";
import { timeWarningText } from "./work-timestamps.js";

type Request = FinalizeSessionInput;
type Fields = Required<FinalizedSessionResult>;
type Answer<K extends keyof Fields> = (
  request: Request,
  entry: FinalizeLogEntry,
  record: WorkSessionRecord,
) => Fields[K] | undefined;
type ItemList = OutstandingItemRejectionReason["list"];

const REQUESTED_ITEMS = {
  resolved: "resolvedOutstandingItemIds",
  superseded: "supersededOutstandingItemIds",
} as const satisfies Record<ItemList, keyof Request>;

/** The links a request asks for, in the order they are written; a kept position counts in this list. */
export function requestedLinks(request: Request): Array<{ id: string; relation: SessionLinkRelation }> {
  return [
    ...(request.parentSessionId ? [{ id: request.parentSessionId, relation: "continues" as const }] : []),
    ...(request.relatedSessionIds ?? []).map((id) => ({ id, relation: "related" as const })),
  ];
}

/** The first position in `list` of each of `ids`; an id the list does not hold is left out. O(|list| + |ids|). */
function positionsOf(list: readonly string[] = [], ids: readonly string[]): number[] {
  const positions = new Map<string, number>();
  list.forEach((id, position) => positions.has(id) || positions.set(id, position));
  return ids.flatMap((id) => positions.get(id) ?? []);
}

function refusedItems(
  request: Request,
  list: ItemList,
  ids: readonly string[],
  reasons: readonly OutstandingItemRejectionReason[],
): RefusedItem[] {
  const reasonOf = new Map(reasons.filter((reason) => reason.list === list).map((reason) => [reason.id, reason]));
  return positionsOf(request[REQUESTED_ITEMS[list]], ids).map((position, index): RefusedItem => {
    const reason = reasonOf.get(ids[index]!);
    if (!reason) return [position, null];
    return reason.requestId ? [position, reason.code, reason.requestId] : [position, reason.code];
  });
}

/** What the write told of the request's lists once the Session's row was there. */
export interface ListOutcomes {
  readonly links: readonly RefusedLink[];
  readonly items: FinalizeItemRefusals;
  readonly notNeeded: NotNeededItems;
  readonly knowledge: KnowledgeFeedbackResult["warningItems"];
  readonly pages: readonly string[];
}

/** The outcomes as they are kept: every id the request named as its position. */
export function listFacts(request: Request, { links, items, notNeeded, knowledge, pages }: ListOutcomes): FirstWrite {
  const missing = (code: KnowledgeFeedbackResult["warningItems"][number]["code"]) =>
    knowledge.filter((item) => item.code === code).map((item) => item.id);
  const applied = positionsOf(request.appliedKnowledgeIds, missing("applied_not_found"));
  const contradicted = positionsOf(request.contradictedKnowledgeIds, missing("contradicted_not_found"));
  // An item this Session closed before (by its start record) is told as superseded, never also as refused.
  const own = new Set(notNeeded.supersededIds);
  const unsuperseded = items.unsupersededIds.filter((id) => !own.has(id));
  return {
    links,
    resolved: refusedItems(request, "resolved", items.unresolvedIds, items.reasons),
    superseded: refusedItems(request, "superseded", unsuperseded, items.reasons),
    supersededNow: positionsOf(request.supersededOutstandingItemIds, notNeeded.supersededIds),
    notNeeded: notNeeded.rewrittenIds,
    ...(applied.length + contradicted.length > 0 ? { knowledge: { applied, contradicted } } : {}),
    pages: positionsOf(request.maintainedKnowledgePages, pages),
  };
}

function at(list: readonly string[] | undefined, positions: readonly number[] | undefined): string[] {
  return (positions ?? []).map((position) => list![position]!);
}

function some<T>(list: T[]): T[] | undefined {
  return list.length > 0 ? list : undefined;
}

function refusedReasons(request: Request, list: ItemList, refused: readonly RefusedItem[] = []) {
  const ids = at(
    request[REQUESTED_ITEMS[list]],
    refused.map(([position]) => position),
  );
  const reasons = refused.flatMap(([, code, requestId], index): OutstandingItemRejectionReason[] =>
    code === null ? [] : [{ id: ids[index]!, list, code, ...(requestId ? { requestId } : {}) }],
  );
  return { ids, reasons };
}

const distinct = (ids: readonly string[] | undefined): string[] => [...new Set(ids ?? [])];

/**
 * Where each field of a finalize answer comes from. `"now"`: the record, the project or the folder named, as this call
 * finds them. `"writing_call"`: said from `written`, which only the call that writes has; nothing of it is kept.
 * A function: what the call that wrote did, from its request and the entry it kept,
 *
 *   first(k).f = ANSWER[f](q, e_k, r),   again(k, t).f = ANSWER[f](q', e_k, r_t),   print(q') = print(q)
 *
 * A function reads the record only to drop what has since been done: shown ⟺ left out by the first call ∧ still needed.
 *
 * A field added to the answer does not compile until it has its row.
 */
const ANSWER: { readonly [K in keyof Fields]: "now" | "writing_call" | Answer<K> } = {
  outcome: "now",
  duplicate: "now",
  session: "now",
  position: "now",
  elsewhere: "now",
  attributed: "now",
  verificationFollowUp: "now",
  changedFilesFollowUp: "now",
  changedFileChangesFollowUp: "now",
  workSummaryFollowUp: "now",
  nextStepsWarnings: "now",
  verificationGapsHint: "now",
  unreportedKnowledge: "now",
  knowledgePageMaintenanceHint: "now",
  relatedOutstandingItems: "now",
  continuedOutstandingItems: "now",
  knowledgeToReview: "now",
  knowledgeToReviewTruncated: "now",
  // The start can be corrected since, so a source said later would be of another time.
  startedAtSource: "writing_call",
  // Told by the request and what is kept of its refusals.
  resolvedOutstandingItemIds: (request, { first }) => {
    const refused = new Set(refusedReasons(request, "resolved", first?.resolved).ids);
    return distinct(request.resolvedOutstandingItemIds).filter((id) => !refused.has(id));
  },
  knowledgeFeedback: ({ appliedKnowledgeIds, contradictedKnowledgeIds }, { first }) => {
    const [applied, contradicted] = [distinct(appliedKnowledgeIds).length, distinct(contradictedKnowledgeIds).length];
    if (applied + contradicted === 0) return undefined;
    return {
      applied: applied - (first?.knowledge?.applied?.length ?? 0),
      contradicted: contradicted - (first?.knowledge?.contradicted?.length ?? 0),
    };
  },
  // Kept.
  redactions: (_request, { redactions }) => redactions ?? { total: 0, byKind: {} },
  privateTagWarnings: (_request, { warnings }) => warnings,
  gitOmitted: (_request, { first }, record) => (record.commitSha === undefined ? first?.gitOmitted : undefined),
  changedFileChangesSource: (_request, { first }) =>
    first?.observedChanges === undefined ? undefined : { serverObservedGit: first.observedChanges },
  baselineChangedFiles: (_request, { first }) => first?.baseline,
  timestampWarnings: (_request, { first }) => some((first?.times ?? []).map(timeWarningText)),
  linkWarnings: (request, { first }) => {
    const links = requestedLinks(request);
    return some((first?.links ?? []).map(([position, code]) => `${links[position]!.id}: ${LINK_REFUSALS[code]}`));
  },
  knowledgeWarnings: ({ appliedKnowledgeIds, contradictedKnowledgeIds }, { first }) =>
    some([
      ...at(appliedKnowledgeIds, first?.knowledge?.applied).map((id) => feedbackWarningText(id, "applied_not_found")),
      ...at(contradictedKnowledgeIds, first?.knowledge?.contradicted).map((id) =>
        feedbackWarningText(id, "contradicted_not_found"),
      ),
    ]),
  knowledgePagesAcknowledged: (request, { first }) => some(at(request.maintainedKnowledgePages, first?.pages)),
  supersededOutstandingItemIds: (request, { first }) => at(request.supersededOutstandingItemIds, first?.supersededNow),
  outstandingItemWarnings: (request, { first }) => {
    const resolved = refusedReasons(request, "resolved", first?.resolved);
    const superseded = refusedReasons(request, "superseded", first?.superseded);
    if (resolved.ids.length + superseded.ids.length === 0) return undefined;
    return finalizeItemWarnings({
      unresolvedIds: resolved.ids,
      unsupersededIds: superseded.ids,
      reasons: [...resolved.reasons, ...superseded.reasons],
    });
  },
  nextStepsRewrite: (_request, { first }) => (first?.notNeeded ? nextStepsRewrite([...first.notNeeded]) : undefined),
};

/** The fields that say what the call that wrote did, for that call and for every repeat of it. */
export function firstWriteAnswer(
  request: Request,
  entry: FinalizeLogEntry,
  record: WorkSessionRecord,
  written: Partial<FinalizedSessionResult> = {},
): Partial<FinalizedSessionResult> {
  return Object.fromEntries(
    Object.entries(ANSWER).flatMap(([field, answer]) => {
      const own = answer === "writing_call" ? written[field as keyof Fields] : undefined;
      const value = typeof answer === "function" ? answer(request, entry, record) : own;
      return value === undefined ? [] : [[field, value]];
    }),
  );
}
