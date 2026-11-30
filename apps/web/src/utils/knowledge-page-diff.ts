import type { KnowledgePageSection } from "@work-intelligence/core";

export type LineDiffKind = "same" | "added" | "removed";

export interface LineDiffEntry {
  kind: LineDiffKind;
  text: string;
}

export type SectionDiffStatus = "added" | "removed" | "changed" | "unchanged";

export interface SectionDiff {
  status: SectionDiffStatus;
  heading: string;
  /** Its place among the sections both versions share changed; the content may have changed too. */
  moved: boolean;
  lines: LineDiffEntry[];
  addedSourceIds: string[];
  removedSourceIds: string[];
}

interface PageTitleChange {
  before: string;
  after: string;
}

interface PageOrderChange {
  before: string[];
  after: string[];
  /** Duplicate headings make pairing unreliable, so no single section is blamed for the move. */
  ambiguous: boolean;
}

export interface KnowledgePageDiff {
  sections: SectionDiff[];
  added: number;
  removed: number;
  changed: number;
  moved: number;
  titleChange: PageTitleChange | null;
  order: PageOrderChange | null;
  /** True only when nothing differs: sections, order and title. */
  identical: boolean;
}

/**
 * Line diff by longest common subsequence; pages are small, so the quadratic table is fine.
 * @internal test-only
 */
export function diffLines(before: string, after: string): LineDiffEntry[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const result: LineDiffEntry[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      result.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      result.push({ kind: "removed", text: a[i++]! });
    } else {
      result.push({ kind: "added", text: b[j++]! });
    }
  }
  while (i < a.length) result.push({ kind: "removed", text: a[i++]! });
  while (j < b.length) result.push({ kind: "added", text: b[j++]! });
  return result;
}

function sourceChanges(before: readonly string[], after: readonly string[]) {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  return {
    addedSourceIds: [...afterSet].filter((id) => !beforeSet.has(id)),
    removedSourceIds: [...beforeSet].filter((id) => !afterSet.has(id)),
  };
}

/** Indexes of the longest strictly increasing run; everything outside it is the smallest set that moved. */
function longestIncreasingIndexes(values: readonly number[]): Set<number> {
  const length = values.map(() => 1);
  const from = values.map(() => -1);
  let best = -1;
  for (let i = 0; i < values.length; i++) {
    for (let j = 0; j < i; j++) {
      if (values[j]! < values[i]! && length[j]! + 1 > length[i]!) {
        length[i] = length[j]! + 1;
        from[i] = j;
      }
    }
    if (best < 0 || length[i]! > length[best]!) best = i;
  }
  const keep = new Set<number>();
  for (let i = best; i >= 0; i = from[i]!) keep.add(i);
  return keep;
}

function hasDuplicateHeading(sections: readonly KnowledgePageSection[]): boolean {
  return new Set(sections.map((item) => item.heading)).size !== sections.length;
}

export function diffKnowledgePages(
  previous: readonly KnowledgePageSection[],
  current: readonly KnowledgePageSection[],
  titles?: { previous: string; current: string },
): KnowledgePageDiff {
  const unmatched = previous.map((section, position) => ({ section, position }));
  const sections: SectionDiff[] = [];
  // Position in the previous version of each matched section, in current order, keyed by its index in `sections`.
  const matched: { sectionIndex: number; position: number }[] = [];
  for (const section of current) {
    const index = unmatched.findIndex((item) => item.section.heading === section.heading);
    if (index < 0) {
      sections.push({
        status: "added",
        heading: section.heading,
        moved: false,
        lines: diffLines("", section.content),
        addedSourceIds: [...new Set(section.sourceSessionIds)],
        removedSourceIds: [],
      });
      continue;
    }
    const [pair] = unmatched.splice(index, 1);
    const old = pair!.section;
    const sources = sourceChanges(old.sourceSessionIds, section.sourceSessionIds);
    const contentChanged = old.content !== section.content;
    const unchanged = !contentChanged && sources.addedSourceIds.length === 0 && sources.removedSourceIds.length === 0;
    matched.push({ sectionIndex: sections.length, position: pair!.position });
    sections.push({
      status: unchanged ? "unchanged" : "changed",
      heading: section.heading,
      moved: false,
      lines: contentChanged ? diffLines(old.content, section.content) : [],
      ...sources,
    });
  }
  for (const { section: old } of unmatched) {
    sections.push({
      status: "removed",
      heading: old.heading,
      moved: false,
      lines: diffLines(old.content, ""),
      addedSourceIds: [],
      removedSourceIds: [...new Set(old.sourceSessionIds)],
    });
  }

  const positions = matched.map((item) => item.position);
  const orderChanged = positions.some((position, index) => index > 0 && position < positions[index - 1]!);
  const ambiguous = hasDuplicateHeading(previous) || hasDuplicateHeading(current);
  if (orderChanged && !ambiguous) {
    const stay = longestIncreasingIndexes(positions);
    matched.forEach((item, index) => {
      if (!stay.has(index)) sections[item.sectionIndex]!.moved = true;
    });
  }
  const order: PageOrderChange | null = orderChanged
    ? { before: previous.map((item) => item.heading), after: current.map((item) => item.heading), ambiguous }
    : null;
  const titleChange =
    titles && titles.previous !== titles.current ? { before: titles.previous, after: titles.current } : null;

  const count = (status: SectionDiffStatus) => sections.filter((item) => item.status === status).length;
  const added = count("added");
  const removed = count("removed");
  const changed = count("changed");
  return {
    sections,
    added,
    removed,
    changed,
    moved: sections.filter((item) => item.moved).length,
    titleChange,
    order,
    identical: added + removed + changed === 0 && order === null && titleChange === null,
  };
}
