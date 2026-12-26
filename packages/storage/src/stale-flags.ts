export interface StaleFlags {
  possiblyStale?: true;
  staleReason?: "broad_applies_to";
  forked?: true;
}

interface StaleSource {
  possiblyStale?: boolean | { reason?: string };
  staleReason?: string;
  forkedWith?: object;
  forked?: boolean;
}

export function staleFlags(source: StaleSource): StaleFlags {
  const stale = source.possiblyStale;
  const reason = typeof stale === "object" ? stale.reason : source.staleReason;
  return {
    ...(stale ? { possiblyStale: true as const } : {}),
    ...(stale && reason === "broad_applies_to" ? { staleReason: "broad_applies_to" as const } : {}),
    ...(source.forkedWith || source.forked ? { forked: true as const } : {}),
  };
}
