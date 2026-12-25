import { knowledgePageHeadingKey } from "@work-intelligence/core";

interface KnowledgePageMergeSection {
  heading: string;
  content: string;
  sourceSessionIds: string[];
}

export interface KnowledgePageMergeSnapshot {
  title: string;
  sections: KnowledgePageMergeSection[];
}

interface KnowledgePageMergeDraftSection {
  heading: string;
  content: string;
  sources: string | string[];
  /** Index of the base section this draft section came from; null for a section added in the editor. */
  baseIndex: number | null;
}

export interface KnowledgePageMergeDraft {
  title: string;
  sections: KnowledgePageMergeDraftSection[];
}

interface MergeFieldConflict<T> {
  mine: T;
  latest: T;
}

export type MergeStructureConflict = "deletedInLatest" | "deletedInDraft";

export interface MergedKnowledgePageSection {
  heading: string;
  content: string;
  sources: string[];
  /** Index in the latest version, or null when the latest version has no such section. */
  baseIndex: number | null;
  fromLatest: boolean;
  headingConflict: MergeFieldConflict<string> | null;
  contentConflict: MergeFieldConflict<string> | null;
  sourcesConflict: MergeFieldConflict<string[]> | null;
  structureConflict: MergeStructureConflict | null;
}

export type KnowledgePageMergeResult =
  | { kind: "manual" }
  | {
      kind: "merged";
      title: string;
      titleConflict: MergeFieldConflict<string> | null;
      sections: MergedKnowledgePageSection[];
      conflicts: number;
      identicalToLatest: boolean;
      orderNote: boolean;
    };

interface NormalizedSection {
  heading: string;
  content: string;
  sources: string[];
}

interface Entry {
  section: MergedKnowledgePageSection;
  draftIndex: number | null;
  latestIndex: number | null;
}

export function splitSourceIds(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\s,，、]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function normalize(section: KnowledgePageMergeSection): NormalizedSection {
  return {
    heading: section.heading.trim(),
    content: section.content.trim(),
    sources: [...new Set(section.sourceSessionIds)],
  };
}

function sameText(left: string, right: string): boolean {
  return left === right;
}

function sameSources(left: string[], right: string[]): boolean {
  const rightSet = new Set(right);
  return left.length === rightSet.size && left.every((id) => rightSet.has(id));
}

function sameSection(left: NormalizedSection, right: NormalizedSection): boolean {
  return left.heading === right.heading && left.content === right.content && sameSources(left.sources, right.sources);
}

function hasDuplicateKey(headings: string[]): boolean {
  const seen = new Set<string>();
  for (const heading of headings) {
    const key = knowledgePageHeadingKey(heading);
    if (!key) continue;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

function mergeValue<T>(
  base: T,
  mine: T,
  latest: T,
  same: (left: T, right: T) => boolean,
): { value: T; conflict: MergeFieldConflict<T> | null } {
  if (same(mine, base)) return { value: latest, conflict: null };
  if (same(latest, base)) return { value: mine, conflict: null };
  if (same(mine, latest)) return { value: mine, conflict: null };
  return { value: mine, conflict: { mine, latest } };
}

function isAscending(values: number[]): boolean {
  return values.every((value, index) => index === 0 || (values[index - 1] ?? 0) < value);
}

function conflictCount(section: MergedKnowledgePageSection): number {
  return (
    (section.headingConflict ? 1 : 0) +
    (section.contentConflict ? 1 : 0) +
    (section.sourcesConflict ? 1 : 0) +
    (section.structureConflict ? 1 : 0)
  );
}

function plainSection(
  value: NormalizedSection,
  baseIndex: number | null,
  fromLatest: boolean,
): MergedKnowledgePageSection {
  return {
    heading: value.heading,
    content: value.content,
    sources: value.sources,
    baseIndex,
    fromLatest,
    headingConflict: null,
    contentConflict: null,
    sourcesConflict: null,
    structureConflict: null,
  };
}

function insertAfterPredecessor(
  ordered: Entry[],
  entry: Entry,
  pick: (candidate: Entry) => number | null,
  own: number,
): void {
  let position = 0;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const candidate = pick(ordered[index]!);
    if (candidate !== null && candidate < own) {
      position = index + 1;
      break;
    }
  }
  ordered.splice(position, 0, entry);
}

function hasKeyCollision(sections: MergedKnowledgePageSection[]): boolean {
  const seen = new Set<string>();
  for (const section of sections) {
    const keys = new Set(
      [section.heading, section.headingConflict?.latest ?? ""].map(knowledgePageHeadingKey).filter(Boolean),
    );
    for (const key of keys) {
      if (seen.has(key)) return true;
    }
    for (const key of keys) seen.add(key);
  }
  return false;
}

function equalsLatest(
  sections: MergedKnowledgePageSection[],
  latest: NormalizedSection[],
  title: string,
  latestTitle: string,
): boolean {
  if (title !== latestTitle.trim() || sections.length !== latest.length) return false;
  return sections.every((section, index) =>
    sameSection({ heading: section.heading, content: section.content, sources: section.sources }, latest[index]!),
  );
}

/** Three-way merge of an unsaved draft onto the latest saved version of a Knowledge page. */
export function mergeKnowledgePageDraft(
  baseSnapshot: KnowledgePageMergeSnapshot,
  draft: KnowledgePageMergeDraft,
  latestSnapshot: KnowledgePageMergeSnapshot,
): KnowledgePageMergeResult {
  const manual: KnowledgePageMergeResult = { kind: "manual" };
  const base = baseSnapshot.sections.map(normalize);
  const latest = latestSnapshot.sections.map(normalize);
  const mine = draft.sections.map((section) =>
    normalize({
      heading: section.heading,
      content: section.content,
      sourceSessionIds: typeof section.sources === "string" ? splitSourceIds(section.sources) : section.sources,
    }),
  );
  if (
    hasDuplicateKey(base.map((section) => section.heading)) ||
    hasDuplicateKey(latest.map((section) => section.heading)) ||
    hasDuplicateKey(mine.map((section) => section.heading))
  ) {
    return manual;
  }

  const draftByBase = new Map<number, number>();
  for (const [draftIndex, section] of draft.sections.entries()) {
    if (section.baseIndex === null) continue;
    if (section.baseIndex < 0 || section.baseIndex >= base.length || draftByBase.has(section.baseIndex)) return manual;
    draftByBase.set(section.baseIndex, draftIndex);
  }

  const latestByKey = new Map(
    latest.map((section, index) => [knowledgePageHeadingKey(section.heading), index] as const),
  );
  const latestOfBase = new Map<number, number>();
  for (const [baseIndex, section] of base.entries()) {
    const key = knowledgePageHeadingKey(section.heading);
    const latestIndex = latestByKey.get(key);
    if (key && latestIndex !== undefined) latestOfBase.set(baseIndex, latestIndex);
  }
  const baseOfLatest = new Map([...latestOfBase.entries()].map(([baseIndex, latestIndex]) => [latestIndex, baseIndex]));

  const title = mergeValue(baseSnapshot.title.trim(), draft.title.trim(), latestSnapshot.title.trim(), sameText);

  const paired: Entry[] = [];
  const latestOnly: Entry[] = [];
  const draftOnly: Entry[] = [];

  for (const [latestIndex, theirs] of latest.entries()) {
    const baseIndex = baseOfLatest.get(latestIndex);
    if (baseIndex === undefined) {
      latestOnly.push({ section: plainSection(theirs, latestIndex, true), draftIndex: null, latestIndex });
      continue;
    }
    const original = base[baseIndex]!;
    const draftIndex = draftByBase.get(baseIndex);
    if (draftIndex === undefined) {
      if (sameSection(theirs, original)) continue;
      const section = plainSection(theirs, latestIndex, false);
      section.structureConflict = "deletedInDraft";
      latestOnly.push({ section, draftIndex: null, latestIndex });
      continue;
    }
    const mineSection = mine[draftIndex]!;
    const heading = mergeValue(original.heading, mineSection.heading, theirs.heading, sameText);
    const content = mergeValue(original.content, mineSection.content, theirs.content, sameText);
    const sources = mergeValue(original.sources, mineSection.sources, theirs.sources, sameSources);
    paired.push({
      section: {
        heading: heading.value,
        content: content.value,
        sources: sources.value,
        baseIndex: latestIndex,
        fromLatest: false,
        headingConflict: heading.conflict,
        contentConflict: content.conflict,
        sourcesConflict: sources.conflict,
        structureConflict: null,
      },
      draftIndex,
      latestIndex,
    });
  }

  for (const [draftIndex, section] of draft.sections.entries()) {
    const mineSection = mine[draftIndex]!;
    if (section.baseIndex === null) {
      draftOnly.push({ section: plainSection(mineSection, null, false), draftIndex, latestIndex: null });
      continue;
    }
    if (latestOfBase.has(section.baseIndex)) continue;
    if (sameSection(mineSection, base[section.baseIndex]!)) continue;
    const kept = plainSection(mineSection, null, false);
    kept.structureConflict = "deletedInLatest";
    draftOnly.push({ section: kept, draftIndex, latestIndex: null });
  }

  const pairedLatestOrder = [...latestOfBase.entries()]
    .sort((left, right) => left[1] - right[1])
    .map(([baseIndex]) => baseIndex);
  const pairedDraftOrder = draft.sections
    .map((section) => section.baseIndex)
    .filter((baseIndex): baseIndex is number => baseIndex !== null && latestOfBase.has(baseIndex));
  const latestReordered = !isAscending(pairedLatestOrder);
  const draftReordered = !isAscending(pairedDraftOrder);

  const ordered = [...paired];
  if (latestReordered) ordered.sort((left, right) => (left.latestIndex ?? 0) - (right.latestIndex ?? 0));
  else ordered.sort((left, right) => (left.draftIndex ?? 0) - (right.draftIndex ?? 0));
  for (const entry of latestOnly) {
    insertAfterPredecessor(ordered, entry, (candidate) => candidate.latestIndex, entry.latestIndex ?? 0);
  }
  for (const entry of draftOnly) {
    insertAfterPredecessor(ordered, entry, (candidate) => candidate.draftIndex, entry.draftIndex ?? 0);
  }

  const sections = ordered.map((entry) => entry.section);
  if (hasKeyCollision(sections)) return manual;

  const conflicts = (title.conflict ? 1 : 0) + sections.reduce((total, section) => total + conflictCount(section), 0);
  return {
    kind: "merged",
    title: title.value,
    titleConflict: title.conflict,
    sections,
    conflicts,
    identicalToLatest: conflicts === 0 && equalsLatest(sections, latest, title.value, latestSnapshot.title),
    orderNote: latestReordered && draftReordered,
  };
}

export function formatKnowledgePageDraftText(
  title: string,
  sections: Array<{ heading: string; content: string; sources: string | string[] }>,
): string {
  const blocks = sections.map((section, index) => {
    const ids = typeof section.sources === "string" ? splitSourceIds(section.sources) : section.sources;
    return [
      `## ${index + 1}. ${section.heading.trim()}`,
      "",
      section.content.trim(),
      "",
      `Sources: ${ids.join(", ")}`,
    ].join("\n");
  });
  return [`# ${title.trim()}`, ...blocks].join("\n\n");
}
