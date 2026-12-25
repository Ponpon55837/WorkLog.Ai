import type { RouteLocationRaw } from "vue-router";
import type { AttentionItem, AttentionKind, KnowledgeRecord, OutstandingItem } from "@work-intelligence/core";
import { knowledgeRoute } from "./knowledge-route";
import { calendarDaysSince, formatPointerDay } from "./format";
import { t, type MessageKey } from "../i18n";

export type GroupedAttentionKind = "decision" | "knowledge" | "knowledge_page";
export type AttentionGroup = { id: string; kind: GroupedAttentionKind; projectId: string; items: AttentionItem[] };
type AttentionEntry = { type: "item"; item: AttentionItem } | { type: "group"; group: AttentionGroup };

/** Records previewed when a group opens. */
export const ATTENTION_GROUP_PREVIEW = 3;

/** Kinds whose pointers are single records; the others already stand for a whole project or request. */
const GROUPED_KINDS: readonly AttentionKind[] = ["decision", "knowledge", "knowledge_page"];

function isGroupedKind(kind: AttentionKind): kind is GroupedAttentionKind {
  return GROUPED_KINDS.includes(kind);
}

export const attentionKindKeys = {
  synthesis: "attention.kinds.synthesis",
  backfill: "attention.kinds.backfill",
  decision: "attention.kinds.decision",
  knowledge: "attention.kinds.knowledge",
  knowledge_page: "attention.kinds.knowledgePage",
  outstanding: "attention.kinds.outstanding",
  metadata: "attention.kinds.metadata",
} as const satisfies Record<AttentionItem["kind"], MessageKey>;
const attentionReasonKeys = {
  failed: "attention.reasons.failed",
  pending: "attention.reasons.pending",
  processing: "attention.reasons.processing",
  review: "attention.reasons.review",
  stale: "attention.reasons.stale",
  requested: "attention.reasons.requested",
  new_data: "attention.reasons.newData",
  open: "attention.reasons.open",
  missing: "attention.reasons.missing",
} as const satisfies Record<AttentionItem["reason"], MessageKey>;

/** Why a pointer is listed. A decision waits for a person, which the shared "pending" wording does not say. */
export function attentionReasonKey(item: Pick<AttentionItem, "kind">, reason: AttentionItem["reason"]): MessageKey {
  if (item.kind === "knowledge" && reason === "review") return "attention.reasons.knowledgeReview";
  if (item.kind === "knowledge" && reason === "stale") return "attention.reasons.knowledgeStale";
  return item.kind === "decision" && reason === "pending"
    ? "attention.reasons.decisionPending"
    : attentionReasonKeys[reason];
}

/** What a project's open items are called: the one thing left, or how many there are. */
export function outstandingTitle(item: Pick<AttentionItem, "count">, only?: Pick<OutstandingItem, "text">): string {
  return only?.text ?? t("attention.outstanding.more", { count: item.count ?? 1 });
}

/** When the one thing left was left, or when the latest of several was. */
export function outstandingSince(
  item: Pick<AttentionItem, "count" | "updatedAt">,
  only?: Pick<OutstandingItem, "sourceSessionCompletedAt">,
): string {
  if ((item.count ?? 1) > 1) return t("attention.outstanding.latest", { day: formatPointerDay(item.updatedAt) });
  if (!only) return "";
  const days = calendarDaysSince(only.sourceSessionCompletedAt);
  return days === 0 ? t("attention.outstanding.leftToday") : t("attention.outstanding.leftDaysAgo", { count: days });
}

/** Why a piece of knowledge is in doubt, naming the files where the record says which; no closing period. */
export function knowledgeDoubt(knowledge: Pick<KnowledgeRecord, "review" | "possiblyStale">): string {
  const sentences: string[] = [];
  if (knowledge.review)
    sentences.push(t("attention.detail.staleReported", { when: formatPointerDay(knowledge.review.at) }));
  const stale = knowledge.possiblyStale;
  if (stale) {
    const sessions =
      stale.sessionCount > 1 ? t("knowledge.sessionsChangedThesePathsSince", { sessionCount: stale.sessionCount }) : "";
    sentences.push(
      `${t("attention.detail.staleChanged", { when: formatPointerDay(stale.completedAt) })} ${stale.paths.join(t("common.listSeparator"))}${sessions}${t("attention.detail.staleMayNotHold")}`,
    );
  }
  return sentences.join(t("common.sentenceEnd"));
}

/** Maps a known domain pointer to fixed application routes, never a source-provided URL. */
export function attentionRoute(item: AttentionItem): RouteLocationRaw {
  const target = item.target;
  const project = target.projectId ? { project: target.projectId } : {};
  switch (target.kind) {
    case "synthesis":
      return {
        name: "reports",
        query: {
          period: target.period,
          date: target.from,
          ...(target.period === "custom" ? { from: target.from, to: target.to } : {}),
          ...project,
        },
      };
    case "backfill":
      return { name: "projects", params: { tab: "backfill" }, query: { ...project, backfillRequest: target.sourceId } };
    case "metadata":
      return { name: "projects", params: { tab: "backfill" }, query: project };
    case "decision":
      return { name: "knowledge", params: { tab: "decisions" }, query: { ...project, decision: target.sourceId } };
    case "knowledge":
      return knowledgeRoute(target.projectId, target.sourceId);
    case "knowledge_page":
      return { name: "knowledge", params: { tab: "pages" }, query: { ...project, knowledgePage: target.sourceId } };
    case "outstanding":
      return { name: "sessions", params: { tab: "outstanding" }, query: { itemProject: target.projectId } };
  }
}

/** The list page that holds every pointer of one kind, optionally narrowed to a project. */
export function attentionSourceRoute(kind: AttentionKind, projectId?: string): RouteLocationRaw {
  const project = projectId ? { project: projectId } : {};
  switch (kind) {
    case "synthesis":
      return { name: "reports", query: project };
    case "backfill":
    case "metadata":
      return { name: "projects", params: { tab: "backfill" }, query: project };
    case "decision":
      return { name: "knowledge", params: { tab: "decisions" }, query: project };
    case "knowledge_page":
      return { name: "knowledge", params: { tab: "pages" }, query: project };
    case "knowledge":
      return { name: "knowledge", params: { tab: "list" }, query: project };
    case "outstanding":
      return { name: "sessions", params: { tab: "outstanding" }, query: projectId ? { itemProject: projectId } : {} };
  }
}

/** The list page that holds a whole group, without pointing at one record. */
export function attentionGroupRoute(group: AttentionGroup): RouteLocationRaw {
  return attentionSourceRoute(group.kind, group.projectId);
}

/** The reason every member of a group shares, or `undefined` when they differ. */
export function sharedAttentionReason(group: AttentionGroup): AttentionItem["reason"] | undefined {
  const [first, ...rest] = group.items;
  return first && rest.every((item) => item.reason === first.reason) ? first.reason : undefined;
}

/** Folds two or more pointers of one kind and project into one entry, placed where the first of them sat. */
export function groupAttentionItems(items: readonly AttentionItem[]): AttentionEntry[] {
  const members = new Map<string, AttentionItem[]>();
  for (const item of items) {
    if (!item.projectId || !isGroupedKind(item.kind)) continue;
    const key = `${item.kind}:${item.projectId}`;
    members.set(key, [...(members.get(key) ?? []), item]);
  }
  const entries: AttentionEntry[] = [];
  const placed = new Set<string>();
  for (const item of items) {
    const key = `${item.kind}:${item.projectId}`;
    const group = members.get(key);
    if (!item.projectId || !isGroupedKind(item.kind) || !group || group.length < 2) {
      entries.push({ type: "item", item });
    } else if (!placed.has(key)) {
      placed.add(key);
      entries.push({ type: "group", group: { id: key, kind: item.kind, projectId: item.projectId, items: group } });
    }
  }
  return entries;
}

/** A decision is waiting for the Agent when its project has an open review request made after the Session finished. */
export function isWaitingForAgent(item: AttentionItem, requestedAtByProject: ReadonlyMap<string, string>): boolean {
  const requestedAt = item.projectId ? requestedAtByProject.get(item.projectId) : undefined;
  return item.kind === "decision" && requestedAt !== undefined && Date.parse(item.updatedAt) <= Date.parse(requestedAt);
}
