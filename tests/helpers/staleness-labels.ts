import type { KnowledgeStaleness } from "../../packages/core/src/index.js";

/** The direct and area counts only describe a flag; what the staleness rule decided is everything else. */
export function withoutChangeLabels(
  staleness: KnowledgeStaleness | undefined,
): Omit<KnowledgeStaleness, "directSessions" | "areaSessions"> | undefined {
  if (!staleness) return undefined;
  const { directSessions: _direct, areaSessions: _area, ...flag } = staleness;
  return flag;
}
