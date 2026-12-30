import type { KnowledgeRecord } from "@work-intelligence/core";
import { t } from "../i18n";

export type TrustCell = "confirmed" | "contradicted";

/** The most cells one trust bar draws; larger counts are scaled down to fit. */
const MAX_TRUST_CELLS = 12;

export function trustCells(confirmed: number, contradicted: number, max = MAX_TRUST_CELLS): TrustCell[] {
  const total = confirmed + contradicted;
  if (total <= 0) return [];
  let confirmedCells = confirmed;
  let contradictedCells = contradicted;
  if (total > max) {
    contradictedCells = contradicted > 0 ? Math.max(1, Math.round((contradicted / total) * max)) : 0;
    confirmedCells = confirmed > 0 ? Math.max(1, max - contradictedCells) : 0;
    contradictedCells = Math.min(contradictedCells, max - confirmedCells);
  }
  return [
    ...Array.from({ length: confirmedCells }, (): TrustCell => "confirmed"),
    ...Array.from({ length: contradictedCells }, (): TrustCell => "contradicted"),
  ];
}

export function broadAppliesToNote({ possiblyStale }: Pick<KnowledgeRecord, "possiblyStale">): string | null {
  const breadth = possiblyStale?.reason === "broad_applies_to" ? possiblyStale.appliesToBreadth : undefined;
  if (!breadth) return null;
  return t("knowledge.broadAppliesToWeakSignal", {
    sessions: breadth.sessions,
    percent: Math.round(breadth.share * 100),
  });
}

/** What is wrong with the Session a record came from, unless its review already says so; no closing period. */
export function sourceStateNote({ sourceState, review }: Pick<KnowledgeRecord, "sourceState" | "review">): string {
  if (!sourceState || review?.reason === "source_voided") return "";
  return t(sourceState === "voided" ? "knowledge.sourceIsVoided" : "knowledge.sourceVerificationFailed");
}

/** How much later work changed what one opened record covers; a list only tells the newest change. */
export function laterChangeNotes(record: Pick<KnowledgeRecord, "possiblyStale" | "broadChangesSince">): string[] {
  const { sessionCount, directSessions, areaSessions } = record.possiblyStale ?? {};
  return [
    ...(sessionCount ? [t("knowledge.sessionsChangedThesePathsSince", { sessionCount })] : []),
    ...(directSessions ? [t("knowledge.directSessions", { count: directSessions })] : []),
    ...(areaSessions ? [t("knowledge.areaSessions", { count: areaSessions })] : []),
    ...(record.broadChangesSince ? [t("knowledge.broadChangesSince", { count: record.broadChangesSince })] : []),
  ];
}

export function appliesToBreadthNotice(result: {
  warnings?: string[];
  appliesToBreadth?: { share: number; sessions: number; broad: boolean };
}): string | null {
  if (!result.appliesToBreadth?.broad) return null;
  return t("knowledge.appliesToTooBroad", {
    sessions: result.appliesToBreadth.sessions,
    percent: Math.round(result.appliesToBreadth.share * 100),
  });
}
