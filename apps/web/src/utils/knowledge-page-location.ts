import { knowledgePageHeadingKey } from "@work-intelligence/core";

/** A section as a search found it: where it was in the page at `version`. */
export interface KnowledgePageSectionTarget {
  index: number;
  heading: string;
  headingUnique: boolean;
  version: number;
}

/**
 * Where that section is in the page as it is now, or null when it cannot be told. A heading found exactly once before
 * and after is the same section; the version alone is not enough, because an import numbers versions again.
 */
export function locateKnowledgePageSection(
  page: { version: number; sections: ReadonlyArray<{ heading: string }> },
  target: KnowledgePageSectionTarget,
): number | null {
  const wanted = knowledgePageHeadingKey(target.heading);
  const keys = page.sections.map((section) => knowledgePageHeadingKey(section.heading));
  if (page.version === target.version && keys[target.index] === wanted) return target.index;
  const found = keys.indexOf(wanted);
  return target.headingUnique && found >= 0 && found === keys.lastIndexOf(wanted) ? found : null;
}
