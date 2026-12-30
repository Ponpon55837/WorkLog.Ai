import type { KnowledgeRecord, KnowledgeSourceState } from "@work-intelligence/core";

/** What a compact entry of a Knowledge item says of it, in the order the flags are written. */
export interface StaleFlags {
  possiblyStale?: true;
  staleReason?: "broad_applies_to";
  forked?: true;
  needsReview?: true;
  sourceState?: KnowledgeSourceState;
}

/** A record as it is read, or an entry that carries the flags already. */
type StaleSource = Partial<Pick<KnowledgeRecord, "forkedWith" | "review" | "sourceState">> & {
  possiblyStale?: boolean | { reason?: string };
  staleReason?: string;
  forked?: boolean;
  needsReview?: boolean;
};

export function staleFlags(source: StaleSource): StaleFlags {
  return { ...laterWorkFlags(source), ...ownFlags(source) };
}

export function isFlagged(source: StaleSource): boolean {
  return Object.keys(staleFlags(source)).length > 0;
}

function laterWorkFlags(source: StaleSource): StaleFlags {
  const stale = source.possiblyStale;
  if (!stale) return {};
  const reason = typeof stale === "object" ? stale.reason : source.staleReason;
  return {
    possiblyStale: true,
    ...(reason === "broad_applies_to" ? { staleReason: "broad_applies_to" as const } : {}),
  };
}

function ownFlags(source: StaleSource): StaleFlags {
  return {
    ...(source.forkedWith || source.forked ? { forked: true as const } : {}),
    ...(source.review || source.needsReview ? { needsReview: true as const } : {}),
    ...(source.sourceState ? { sourceState: source.sourceState } : {}),
  };
}
