import type { RouteLocationRaw } from "vue-router";
import {
  isAttentionItemGroup,
  type AttentionEntry,
  type AttentionItem,
  type AttentionItemGroup,
  type KnowledgeRecord,
  type OutstandingItem,
} from "@work-intelligence/core";
import { knowledgePageTitle } from "./knowledge-page-words";
import { knowledgeRoute } from "./knowledge-route";
import { sourceStateNote } from "./knowledge-trust";
import { calendarDaysSince, formatPointerDay } from "./format";
import { t, type MessageKey } from "../i18n";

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
  forked: "attention.reasons.forked",
  stale: "attention.reasons.stale",
  requested: "attention.reasons.requested",
  new_data: "attention.reasons.newData",
  open: "attention.reasons.open",
  missing: "attention.reasons.missing",
} as const satisfies Record<AttentionItem["reason"], MessageKey>;

/**
 * Why a pointer is listed. A decision waits for a person, which the shared "pending" wording does not say.
 * @internal test-only
 */
export function attentionReasonKey(
  item: Pick<AttentionItem, "kind" | "sourceVoided">,
  reason: AttentionItem["reason"],
): MessageKey {
  if (item.sourceVoided) return "attention.reasons.knowledgeSourceVoided";
  if (item.kind === "knowledge" && reason === "review") return "attention.reasons.knowledgeReview";
  if (item.kind === "knowledge" && reason === "stale") return "attention.reasons.knowledgeStale";
  if (item.kind === "knowledge_page" && reason === "review") return "attention.reasons.pageReview";
  return item.kind === "decision" && reason === "pending"
    ? "attention.reasons.decisionPending"
    : attentionReasonKeys[reason];
}

/** That reason with its count, or that nobody can count what the request asks for. */
export function attentionReasonText(item: AttentionItem): string {
  return item.unreadable
    ? t("unreadable.sourceCount")
    : t(attentionReasonKey(item, item.reason), { count: item.count ?? 1 });
}

/** What a pointer other than a project's open items is called. */
export function attentionTitle(item: Pick<AttentionItem, "kind" | "title">): string {
  const title = item.kind === "knowledge_page" ? knowledgePageTitle(item.title) : item.title;
  return title || t(attentionKindKeys[item.kind]);
}

/** Why the members of a group wait: Knowledge under review can wait for either of two reasons. */
export function attentionGroupReasonKey({ kind, reason }: AttentionItemGroup): MessageKey {
  return kind === "knowledge" && reason === "review"
    ? "attention.reasons.knowledgeReviewGroup"
    : attentionReasonKey({ kind }, reason);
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
export function knowledgeDoubt(knowledge: Pick<KnowledgeRecord, "review" | "possiblyStale" | "sourceState">): string {
  const sentences: string[] = [];
  if (knowledge.review) {
    const unsupported = knowledge.review.reason === "source_voided";
    sentences.push(
      t(unsupported ? "attention.detail.staleSourceVoided" : "attention.detail.staleReported", {
        when: formatPointerDay(knowledge.review.at),
      }),
    );
  }
  const source = sourceStateNote(knowledge);
  if (source) sentences.push(source);
  const stale = knowledge.possiblyStale;
  if (stale) {
    const { sessionCount = 1 } = stale;
    const sessions = sessionCount > 1 ? t("attention.detail.staleSessions", { sessionCount }) : "";
    sentences.push(
      `${t("attention.detail.staleChanged", { when: formatPointerDay(stale.completedAt) })} ${stale.paths.join(t("common.listSeparator"))}${sessions}${t("attention.detail.staleMayNotHold")}`,
    );
  }
  return sentences.join(t("common.sentenceSeparator"));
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

const GROUP_TABS: Record<AttentionItemGroup["kind"], string> = {
  decision: "decisions",
  knowledge: "list",
  knowledge_page: "pages",
};

/** The list page that holds a whole group, without pointing at one record. */
export function attentionGroupRoute(group: Pick<AttentionItemGroup, "kind" | "projectId">): RouteLocationRaw {
  return { name: "knowledge", params: { tab: GROUP_TABS[group.kind] }, query: { project: group.projectId } };
}

/** How many reminders the rows stand for. */
export function remindersIn(entries: readonly AttentionEntry[]): number {
  return entries.reduce((sum, entry) => sum + (isAttentionItemGroup(entry) ? entry.count : 1), 0);
}

/** The place of each listed reminder among all of them, from 1: a group takes as many places as it has members. */
export function reminderPlaces(entries: readonly AttentionEntry[]): Map<string, number> {
  const places = new Map<string, number>();
  let before = 0;
  for (const entry of entries) {
    const listed = isAttentionItemGroup(entry) ? entry.preview : [entry];
    listed.forEach((item, index) => places.set(item.id, before + index + 1));
    before += remindersIn([entry]);
  }
  return places;
}

/** A decision is waiting for the Agent when its project has an open review request made after the Session finished. */
export function isWaitingForAgent(
  item: Pick<AttentionItem, "kind" | "projectId" | "updatedAt">,
  requestedAtByProject: ReadonlyMap<string, string>,
): boolean {
  const requestedAt = item.projectId ? requestedAtByProject.get(item.projectId) : undefined;
  return item.kind === "decision" && requestedAt !== undefined && Date.parse(item.updatedAt) <= Date.parse(requestedAt);
}

/**
 * How many of a group wait for the Agent. Members run from the newest to the oldest, so those that wait are the ones
 * after the last that does not; nothing when the preview ends before the first that waits.
 */
export function waitingInGroup(
  { preview, count }: AttentionItemGroup,
  requestedAtByProject: ReadonlyMap<string, string>,
): number | undefined {
  const first = preview.findIndex((item) => isWaitingForAgent(item, requestedAtByProject));
  return first < 0 ? undefined : count - first;
}
