import type { RouteLocationRaw } from "vue-router";
import {
  isAttentionItemGroup,
  type AttentionEntry,
  type AttentionItem,
  type AttentionItemGroup,
} from "@work-intelligence/core";
import { knowledgeRoute } from "./knowledge-route";
import type { MessageKey } from "../i18n";

export const attentionKindKeys = {
  synthesis: "attention.kinds.synthesis",
  backfill: "attention.kinds.backfill",
  decision: "attention.kinds.decision",
  knowledge: "attention.kinds.knowledge",
  knowledge_page: "attention.kinds.knowledgePage",
  outstanding: "attention.kinds.outstanding",
  metadata: "attention.kinds.metadata",
} as const satisfies Record<AttentionItem["kind"], MessageKey>;
export const attentionReasonKeys = {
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
