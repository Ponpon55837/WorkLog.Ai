import type {
  FinalizedSessionResult,
  FinalizeItemReason,
  FinalizeLinkRefusal,
  FinalizeReferenceReason,
  FinalizeSessionInput,
  NextStepsLack,
  OutstandingItemList,
  OutstandingItemRejectionReason,
  SessionLinkRelation,
  WorkSessionRecord,
} from "@work-intelligence/core";
import {
  linkRefusalOf,
  type FinalizeLogEntry,
  type FirstWrite,
  type RefusedItem,
  type RefusedLink,
  type ReportPlaces,
} from "./finalize-log-entry.js";
import type { KnowledgeFeedbackResult, NamedKnowledge } from "./knowledge-service.js";
import {
  finalizeItemWarnings,
  nextStepsRewrite,
  saysClosed,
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

/** One link a request asks for: the argument that names it and the relation that argument means. */
export interface RequestedLink {
  id: string;
  list: "parentSessionId" | "relatedSessionIds";
  relation: SessionLinkRelation;
}

/** The links a request asks for, in the order they are written; a kept position counts in this list. */
function requestedLinks(request: Pick<Request, "parentSessionId" | "relatedSessionIds">): RequestedLink[] {
  const { parentSessionId, relatedSessionIds = [] } = request;
  return [
    ...(parentSessionId ? [{ id: parentSessionId, list: "parentSessionId", relation: "continues" } as const] : []),
    ...relatedSessionIds.map((id) => ({ id, list: "relatedSessionIds", relation: "related" }) as const),
  ];
}

/**
 * The links a call writes: links(x) = the first of `requestedLinks` that names x, so each Session has one relation and
 * the parent goes before related. `position` stays the place in `requestedLinks`, which a kept refusal counts in. O(k).
 */
export function linksToWrite(request: Pick<Request, "parentSessionId" | "relatedSessionIds">) {
  const first = new Map<string, RequestedLink & { position: number }>();
  requestedLinks(request).forEach((link, position) => first.has(link.id) || first.set(link.id, { ...link, position }));
  return [...first.values()];
}

/** The first position in `list` of each of `ids`; an id the list does not hold is left out. O(|list| + |ids|). */
function positionsOf(list: readonly string[] = [], ids: readonly string[]): number[] {
  const positions = new Map<string, number>();
  list.forEach((id, position) => positions.has(id) || positions.set(id, position));
  return ids.flatMap((id) => positions.get(id) ?? []);
}

function refusedItems(
  request: Request,
  list: OutstandingItemList,
  ids: readonly string[],
  reasons: readonly OutstandingItemRejectionReason[],
): RefusedItem[] {
  const reasonOf = new Map(reasons.filter((reason) => reason.list === list).map((reason) => [reason.id, reason]));
  return positionsOf(request[list], ids).map((position, index): RefusedItem => {
    const reason = reasonOf.get(ids[index]!);
    if (!reason) return [position, null];
    return reason.requestId ? [position, reason.code, reason.requestId] : [position, reason.code];
  });
}

/** How what the first call left out stands for the call that answers. */
export interface LeftOutNow {
  /** What stands in the way of an item left out; an item nothing stands against has no row. */
  readonly items: readonly OutstandingItemRejectionReason[];
  readonly nextStepsLack: NextStepsLack | undefined;
  /** `done`: the pair has the link the request asks for. */
  readonly links: {
    readonly done: ReadonlySet<string>;
    readonly blocked: ReadonlyMap<string, FinalizeLinkRefusal>;
  };
  readonly knowledge: NamedKnowledge;
  readonly unreadablePages: ReadonlySet<string>;
}

/** What the write told of the request's lists once the Session's row was there. */
export interface ListOutcomes {
  readonly links: readonly RefusedLink[];
  readonly items: FinalizeItemRefusals;
  readonly notNeeded: NotNeededItems;
  readonly held: number | undefined;
  readonly heldForReview: number | undefined;
  readonly knowledge: KnowledgeFeedbackResult;
  readonly pages: { readonly acknowledged: readonly string[]; readonly unreadable: readonly string[] };
}

/** The outcomes as they are kept: every id the request named as its position. */
export function listFacts(request: Request, outcomes: ListOutcomes): FirstWrite {
  const { links, items, notNeeded, held, heldForReview, knowledge, pages } = outcomes;
  const refused = (code: KnowledgeFeedbackResult["warningItems"][number]["code"]) =>
    knowledge.warningItems.filter((item) => item.code === code).map((item) => item.id);
  const places = (appliedIds: readonly string[], contradictedIds: readonly string[]): ReportPlaces | undefined => {
    const applied = positionsOf(request.appliedKnowledgeIds, appliedIds);
    const contradicted = positionsOf(request.contradictedKnowledgeIds, contradictedIds);
    return applied.length + contradicted.length > 0 ? { applied, contradicted } : undefined;
  };
  const reports = (outcome: "not_found" | "already_corrected") =>
    places(refused(`applied_${outcome}`), refused(`contradicted_${outcome}`));
  const { conventionsWithdrawn = [], conventionsStillWithdrawn = [] } = knowledge.conventions;
  // An item this Session closed before (by its start record) is told as superseded, never also as refused.
  const own = new Set(notNeeded.supersededIds);
  const unsuperseded = items.unsupersededIds.filter((id) => !own.has(id));
  return {
    links,
    resolved: refusedItems(request, "resolvedOutstandingItemIds", items.unresolvedIds, items.reasons),
    superseded: refusedItems(request, "supersededOutstandingItemIds", unsuperseded, items.reasons),
    supersededNow: positionsOf(request.supersededOutstandingItemIds, notNeeded.supersededIds),
    notNeeded: notNeeded.rewrittenIds,
    held,
    heldForReview,
    knowledge: reports("not_found"),
    corrected: reports("already_corrected"),
    conventions: places(conventionsStillWithdrawn, conventionsWithdrawn),
    pages: positionsOf(request.maintainedKnowledgePages, pages.acknowledged),
    pagesUnreadable: positionsOf(request.maintainedKnowledgePages, pages.unreadable),
  };
}

function at(list: readonly string[] | undefined, positions: readonly number[] | undefined): string[] {
  return (positions ?? []).map((position) => list![position]!);
}

function reportsAt(request: Request, places: ReportPlaces | undefined) {
  return [
    ...at(request.appliedKnowledgeIds, places?.applied).map((id) => ({ id, list: "appliedKnowledgeIds" }) as const),
    ...at(request.contradictedKnowledgeIds, places?.contradicted).map(
      (id) => ({ id, list: "contradictedKnowledgeIds" }) as const,
    ),
  ];
}

function some<T>(list: T[]): T[] | undefined {
  return list.length > 0 ? list : undefined;
}

function refusedReasons(request: Request, list: OutstandingItemList, refused: readonly RefusedItem[] = []) {
  const ids = at(
    request[list],
    refused.map(([position]) => position),
  );
  const reasons = refused.flatMap(([, code, requestId], index): OutstandingItemRejectionReason[] =>
    code === null ? [] : [{ id: ids[index]!, list, code, ...(requestId ? { requestId } : {}) }],
  );
  return { ids, reasons };
}

/**
 * What the first call left out, by the ids of its request, each id once in its list; a Session named as the parent and
 * as related is one link, told as the parent. Nothing of a voided record: its work no longer counts, and the calls that
 * would close an item for it refuse.
 */
export function leftOut(request: Request, kept: FirstWrite | undefined, record: WorkSessionRecord) {
  const first = record.voided ? undefined : kept;
  const requested = requestedLinks(request);
  const links = new Map<string, RequestedLink & { code: FinalizeLinkRefusal["code"] }>();
  for (const [position, code] of first?.links ?? []) {
    const link = requested[position]!;
    if (!links.has(link.id)) links.set(link.id, { ...link, code });
  }
  return {
    resolved: refusedReasons(request, "resolvedOutstandingItemIds", first?.resolved),
    superseded: refusedReasons(request, "supersededOutstandingItemIds", first?.superseded),
    links: [...links.values()],
    knowledge: reportsAt(request, first?.knowledge),
    corrected: reportsAt(request, first?.corrected),
    conventions: reportsAt(request, first?.conventions),
    pages: at(request.maintainedKnowledgePages, first?.pagesUnreadable),
  };
}

/** For the call that writes: everything left out stands as it was just found, so nothing is read again. */
function asKept(request: Request, first: FirstWrite | undefined, record: WorkSessionRecord): LeftOutNow {
  const { resolved, superseded, knowledge, conventions, pages } = leftOut(request, first, record);
  const requested = requestedLinks(request);
  const refusals = (first?.links ?? []).map((kept) => [requested[kept[0]]!.id, linkRefusalOf(kept)] as const);
  return {
    items: [...resolved.reasons, ...superseded.reasons],
    nextStepsLack: undefined,
    links: { done: new Set(), blocked: new Map(refusals) },
    knowledge: {
      done: new Set(),
      blocked: new Map(knowledge.map(({ id }) => [id, { code: "not_found" }])),
      conventionLost: new Set(conventions.map(({ id }) => id)),
    },
    unreadablePages: new Set(pages),
  };
}

/**
 * The items of one list still to be told, each with what stands in its way now:
 *
 *   told   = { x ∈ refused | ¬(closed(now(x)) ∧ ¬closed(first(x))) }   closed since the call: not told
 *   reason = now(x) ?? (superseded → nextStepsLack) ?? (first(x) → not_saved)
 *
 * An item refused for no reason the store can name is never said to be free.
 */
function stillLeftOut(list: OutstandingItemList, refused: ReturnType<typeof refusedReasons>, now: LeftOutNow) {
  const first = new Map(refused.reasons.map(({ id, code }) => [id, code]));
  const current = new Map(now.items.filter((reason) => reason.list === list).map((reason) => [reason.id, reason]));
  const ids = refused.ids.filter((id) => !saysClosed(current.get(id)?.code) || saysClosed(first.get(id)));
  const unblocked = list === "supersededOutstandingItemIds" ? now.nextStepsLack : undefined;
  const reasons = ids.flatMap((id): FinalizeItemReason[] => {
    const standing = current.get(id);
    if (standing) return [standing];
    const code = unblocked ?? (first.has(id) ? "not_saved" : undefined);
    return code ? [{ id, list, code }] : [];
  });
  return { ids, reasons };
}

/** The links or Knowledge ids still to be told: { x ∈ refused | ¬done(x) }, reason = blocked(x) ?? not_saved. */
function referencesLeftOut<
  List extends Exclude<FinalizeReferenceReason["list"], "maintainedKnowledgePages">,
  Refusal extends { readonly code: string },
>(
  refused: ReadonlyArray<{ readonly id: string; readonly list: List }>,
  now: { readonly done: ReadonlySet<string>; readonly blocked: ReadonlyMap<string, Refusal> },
) {
  return refused
    .filter(({ id }) => !now.done.has(id))
    .map(({ id, list }) => ({ id, list, ...(now.blocked.get(id) ?? { code: "not_saved" as const }) }));
}

/** The conventions of one of the request's lists that the call left without their mark, while they are without it. */
function conventionsLost(list: ReturnType<typeof reportsAt>[number]["list"]) {
  return (request: Request, { first }: FinalizeLogEntry, record: WorkSessionRecord, now: LeftOutNow) =>
    some(
      leftOut(request, first, record)
        .conventions.filter((report) => report.list === list && now.knowledge.conventionLost.has(report.id))
        .map(({ id }) => id),
    );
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
  decisionsUnsaid: "now",
  originUnsaid: "now",
  placesAllChanged: "now",
  nextStepsWarnings: "now",
  verificationGapsHint: "now",
  unreportedKnowledge: "now",
  knowledgePageMaintenanceHint: "now",
  relatedOutstandingItems: "now",
  continuedOutstandingItems: "now",
  knowledgeToReview: "now",
  knowledgeToReviewTotal: "now",
  knowledgeToReviewTruncated: "now",
  // The start can be corrected since, so a source said later would be of another time.
  startedAtSource: "writing_call",
  // Told by the request and what is kept of its refusals.
  resolvedOutstandingItemIds: (request, { first }) => {
    const refused = new Set(refusedReasons(request, "resolvedOutstandingItemIds", first?.resolved).ids);
    return distinct(request.resolvedOutstandingItemIds).filter((id) => !refused.has(id));
  },
  knowledgeFeedback: ({ appliedKnowledgeIds, contradictedKnowledgeIds }, { first }) => {
    const [applied, contradicted] = [distinct(appliedKnowledgeIds).length, distinct(contradictedKnowledgeIds).length];
    if (applied + contradicted === 0) return undefined;
    const refused = (kind: keyof ReportPlaces) =>
      (first?.knowledge?.[kind]?.length ?? 0) + (first?.corrected?.[kind]?.length ?? 0);
    return { applied: applied - refused("applied"), contradicted: contradicted - refused("contradicted") };
  },
  // Kept.
  redactions: (_request, { redactions }) => redactions ?? { total: 0, byKind: {} },
  privateTagWarnings: (_request, { warnings }) => warnings,
  replaced: (_request, { replaced }) => replaced,
  keptUnlisted: (_request, { keptUnlisted }) => keptUnlisted,
  conventionsWithdrawn: conventionsLost("contradictedKnowledgeIds"),
  conventionsStillWithdrawn: conventionsLost("appliedKnowledgeIds"),
  handoffMaskedWhole: (_request, { first }) => first?.handoffMaskedWhole,
  gitOmitted: (_request, { first }, record) => (record.commitSha === undefined ? first?.gitOmitted : undefined),
  changedFileChangesSource: (_request, { first }) =>
    first?.observedChanges === undefined ? undefined : { serverObservedGit: first.observedChanges },
  baselineChangedFiles: (_request, { first }) => first?.baseline,
  timestampWarnings: (_request, { first }, record) =>
    some(stillUnusual(first?.times ?? [], record).map(timeWarningText)),
  timestampWarningCodes: (_request, { first }, record) =>
    some(stillUnusual(first?.times ?? [], record).map(([code]) => code)),
  referenceWarnings: (request, { first }, record, now) => {
    const { links, knowledge, corrected, pages } = leftOut(request, first, record);
    return some<FinalizeReferenceReason>([
      ...referencesLeftOut(links, now.links),
      ...referencesLeftOut(knowledge, now.knowledge),
      ...corrected.map((report) => ({ ...report, code: "already_corrected" as const })),
      ...pages
        .filter((slug) => now.unreadablePages.has(slug))
        .map((id) => ({ id, list: "maintainedKnowledgePages", code: "sections_unreadable" }) as const),
    ]);
  },
  knowledgePagesAcknowledged: (request, { first }) => some(at(request.maintainedKnowledgePages, first?.pages)),
  supersededOutstandingItemIds: (request, { first }) => at(request.supersededOutstandingItemIds, first?.supersededNow),
  outstandingItemWarnings: (request, { first }, record, now) => {
    const refused = leftOut(request, first, record);
    const resolved = stillLeftOut("resolvedOutstandingItemIds", refused.resolved, now);
    const superseded = stillLeftOut("supersededOutstandingItemIds", refused.superseded, now);
    if (resolved.ids.length + superseded.ids.length === 0) return undefined;
    return finalizeItemWarnings({
      unresolvedIds: resolved.ids,
      unsupersededIds: superseded.ids,
      reasons: [...resolved.reasons, ...superseded.reasons],
    });
  },
  heldItems: (_request, { first }) => first?.held,
  heldForReview: (_request, { first }) => first?.heldForReview,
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
