import type {
  KnowledgeDigest,
  KnowledgeRecord,
  OutstandingItem,
  SessionDigest,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import { toldFiles } from "./session-files.js";
import { recordedVerification } from "./session-verification.js";
import { staleFlags } from "./stale-flags.js";
import { marksOf } from "./stored-fields.js";

export const DIGEST_SUMMARY_LENGTH = 400;
export const DIGEST_KNOWLEDGE_LENGTH = 400;
export const DIGEST_ITEM_LENGTH = 200;
export const DIGEST_OPEN_ITEMS = 3;

export function toSessionDigest(session: WorkSessionRecord, openItems: readonly string[]): SessionDigest {
  return {
    id: session.id,
    projectId: session.projectId,
    ...(session.projectName ? { projectName: session.projectName } : {}),
    title: session.title,
    summary: truncateText(session.summary, DIGEST_SUMMARY_LENGTH),
    ...(session.startedAt ? { startedAt: session.startedAt } : {}),
    completedAt: session.completedAt,
    updatedAt: session.updatedAt,
    ...(session.gitBranch ? { gitBranch: session.gitBranch } : {}),
    ...(session.checkout ? { checkout: session.checkout } : {}),
    ...recordedVerification(session),
    changedFilesCount: toldFiles(session).counts.changedFilesCount,
    openItems: openItems.slice(0, DIGEST_OPEN_ITEMS).map((item) => truncateText(item, DIGEST_ITEM_LENGTH)),
    ...marksOf(session, ["workSummary", "changedFiles"]),
  };
}

/** A digest without the `updatedAt` that repeats its `completedAt`: a reader takes an absent one as `completedAt`. */
export function withoutRepeatedUpdate<Digest extends { completedAt: string; updatedAt?: string }>(
  digest: Digest,
): Omit<Digest, "updatedAt"> & { updatedAt?: string } {
  const { updatedAt, ...rest } = digest;
  return updatedAt !== undefined && updatedAt !== digest.completedAt ? { ...rest, updatedAt } : rest;
}

export function toSessionDigests(
  sessions: readonly WorkSessionRecord[],
  pendingItems: readonly OutstandingItem[],
): SessionDigest[] {
  const openItemsBySession = new Map<string, string[]>();
  for (const item of pendingItems) {
    const openItems = openItemsBySession.get(item.sourceSessionId) ?? [];
    if (openItems.length >= DIGEST_OPEN_ITEMS) continue;
    openItems.push(item.text);
    openItemsBySession.set(item.sourceSessionId, openItems);
  }

  return sessions.map((session) => toSessionDigest(session, openItemsBySession.get(session.id) ?? []));
}

export function toKnowledgeDigest(knowledge: KnowledgeRecord): KnowledgeDigest {
  return {
    id: knowledge.id,
    projectId: knowledge.projectId,
    ...(knowledge.projectName ? { projectName: knowledge.projectName } : {}),
    ...(knowledge.sessionId ? { sessionId: knowledge.sessionId } : {}),
    kind: knowledge.kind,
    title: knowledge.title,
    excerpt: truncateText(knowledge.body, DIGEST_KNOWLEDGE_LENGTH),
    tags: knowledge.tags,
    updatedAt: knowledge.updatedAt,
    ...staleFlags(knowledge),
    ...marksOf(knowledge, ["tags"]),
  };
}
