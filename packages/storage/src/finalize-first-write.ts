import type {
  FinalizedSessionResult,
  FinalizeItemReason,
  FinalizeLinkRefusalCode,
  FinalizeReferenceReason,
  FinalizeSessionInput,
  OutstandingItemRejectionReason,
  SessionLinkRelation,
  WorkSessionRecord,
} from "@work-intelligence/core";
import type { FinalizeLogEntry, FirstWrite, RefusedItem, RefusedLink } from "./finalize-log-entry.js";
import type { KnowledgeFeedbackResult, NamedKnowledge } from "./knowledge-service.js";
import {
  finalizeItemWarnings,
  nextStepsRewrite,
  type FinalizeItemRefusals,
  type NotNeededItems,
} from "./outstanding-item-service.js";
import { timeWarningText, stillUnusual } from "./work-timestamps.js";

type Request = FinalizeSessionInput;
type Fields = Required<FinalizedSessionResult>;
type Answer<K extends keyof Fields> = (
  request: Request,
  entry: FinalizeLogEntry,
  record: WorkSessionRecord,
  now: LeftOutNow,
) => Fields[K] | undefined;
/** What the call itself closed: not given `now`, so it cannot follow what happened since. */
type ClosedByCall = "resolvedOutstandingItemIds" | "supersededOutstandingItemIds";
type WriteAnswer<K extends keyof Fields> = (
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
export function requestedLinks(
  request: Pick<Request, "parentSessionId" | "relatedSessionIds">,
): Array<{ id: string; relation: SessionLinkRelation }> {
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

/** How what the first call left out stands for the call that answers. */
export interface LeftOutNow {
  /** What stands in the way of an item left out; an item nothing stands against has no row. */
  readonly items: readonly OutstandingItemRejectionReason[];
  readonly hasNextSteps: boolean;
  /** `done`: a live link joins them to the Session. */
  readonly links: {
    readonly done: ReadonlySet<string>;
    readonly blocked: ReadonlyMap<string, FinalizeLinkRefusalCode>;
  };
  readonly knowledge: NamedKnowledge;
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

/**
 * What the first call left out, by the ids of its request, each id once in its list. Nothing of a voided record: its
 * work no longer counts, and the calls that would close an item for it refuse.
 */
export function leftOut(request: Request, kept: FirstWrite | undefined, record: WorkSessionRecord) {
  const first = record.voided ? undefined : kept;
  const links = requestedLinks(request).map(({ id }) => id);
  return {
    resolved: refusedReasons(request, "resolved", first?.resolved),
    superseded: refusedReasons(request, "superseded", first?.superseded),
    links: [...new Map((first?.links ?? []).map(([position, code]) => [links[position]!, code]))],
    applied: at(request.appliedKnowledgeIds, first?.knowledge?.applied),
    contradicted: at(request.contradictedKnowledgeIds, first?.knowledge?.contradicted),
  };
}

/** For the call that writes: everything left out stands as it was just found, so nothing is read again. */
function asKept(request: Request, first: FirstWrite | undefined, record: WorkSessionRecord): LeftOutNow {
  const { resolved, superseded, links, applied, contradicted } = leftOut(request, first, record);
  return {
    items: [...resolved.reasons, ...superseded.reasons],
    hasNextSteps: true,
    links: { done: new Set(), blocked: new Map(links) },
    knowledge: { done: new Set(), blocked: new Map([...applied, ...contradicted].map((id) => [id, "not_found"])) },
  };
}

/**
 * The items of one list still to be told, each with what stands in its way now:
 *
 *   told   = { x ∈ refused | ¬(now(x) = not_pending ∧ first(x) ≠ not_pending) }   closed since the call: not told
 *   reason = now(x) ?? (superseded ∧ ¬hasNextSteps → no_next_steps) ?? (first(x) → open_now)
 *
 * An item refused for no reason the store can name is never said to be open.
 */
function stillLeftOut(list: ItemList, refused: ReturnType<typeof refusedReasons>, now: LeftOutNow) {
  const first = new Map(refused.reasons.map(({ id, code }) => [id, code]));
  const current = new Map(now.items.filter((reason) => reason.list === list).map((reason) => [reason.id, reason]));
  const ids = refused.ids.filter((id) => current.get(id)?.code !== "not_pending" || first.get(id) === "not_pending");
  const unblocked = list === "superseded" && !now.hasNextSteps ? "no_next_steps" : undefined;
  const reasons = ids.flatMap((id): FinalizeItemReason[] => {
    const standing = current.get(id);
    if (standing) return [standing];
    const code = unblocked ?? (first.has(id) ? "open_now" : undefined);
    return code ? [{ id, list, code }] : [];
  });
  return { ids, reasons };
}

/** The links or Knowledge ids of one list still to be told: { x ∈ refused | ¬done(x) }, reason = blocked(x) ?? open_now. */
function referencesLeftOut<List extends FinalizeReferenceReason["list"], Code extends string>(
  list: List,
  refused: readonly string[],
  now: { readonly done: ReadonlySet<string>; readonly blocked: ReadonlyMap<string, Code> },
) {
  return refused
    .filter((id) => !now.done.has(id))
    .map((id) => ({ id, list, code: now.blocked.get(id) ?? ("open_now" as const) }));
}

const distinct = (ids: readonly string[] | undefined): string[] => [...new Set(ids ?? [])];

/**
 * Where each field of a finalize answer comes from. `"now"`: the record, the project or the folder named, as this call
 * finds them. `"writing_call"`: said from `written`, which only the call that writes has; nothing of it is kept.
 * A function: what the call that wrote did, from its request and the entry it kept,
 *
 *   first(k).f = ANSWER[f](q, e_k, r, s),   again(k, t).f = ANSWER[f](q', e_k, r_t, s_t),   print(q') = print(q)
 *
 * A function reads the record and `now` (s) only to drop what has since been done and to say what stands in the way:
 * shown ⟺ left out by the first call ∧ still needed. An item already closed when the call named it is told whatever
 * happened since.
 *
 * A field added to the answer does not compile until it has its row.
 */
const ANSWER: {
  readonly [K in keyof Fields]: "now" | "writing_call" | (K extends ClosedByCall ? WriteAnswer<K> : Answer<K>);
} = {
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
  timestampWarnings: (_request, { first }, record) =>
    some(stillUnusual(first?.times ?? [], record).map(timeWarningText)),
  referenceWarnings: (request, { first }, record, now) => {
    const { links, applied, contradicted } = leftOut(request, first, record);
    return some<FinalizeReferenceReason>([
      ...referencesLeftOut(
        "link",
        links.map(([id]) => id),
        now.links,
      ),
      ...referencesLeftOut("applied", applied, now.knowledge),
      ...referencesLeftOut("contradicted", contradicted, now.knowledge),
    ]);
  },
  knowledgePagesAcknowledged: (request, { first }) => some(at(request.maintainedKnowledgePages, first?.pages)),
  supersededOutstandingItemIds: (request, { first }) => at(request.supersededOutstandingItemIds, first?.supersededNow),
  outstandingItemWarnings: (request, { first }, record, now) => {
    const refused = leftOut(request, first, record);
    const resolved = stillLeftOut("resolved", refused.resolved, now);
    const superseded = stillLeftOut("superseded", refused.superseded, now);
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
  now: LeftOutNow = asKept(request, entry.first, record),
  written: Partial<FinalizedSessionResult> = {},
): Partial<FinalizedSessionResult> {
  return Object.fromEntries(
    Object.entries(ANSWER).flatMap(([field, answer]) => {
      const own = answer === "writing_call" ? written[field as keyof Fields] : undefined;
      const value = typeof answer === "function" ? answer(request, entry, record, now) : own;
      return value === undefined ? [] : [[field, value]];
    }),
  );
}
