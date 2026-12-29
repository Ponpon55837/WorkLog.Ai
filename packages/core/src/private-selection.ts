/**
 * The one set of rules for where a private block lies in a Session's text, shared by the server that checks a
 * selection and the editor that makes one, so both count in the same text.
 */

/** A Session text field a write can select a private block in. */
export const PRIVATE_SELECTION_FIELDS = [
  "title",
  "summary",
  "workSummary.outcomes",
  "workSummary.scope",
  "workSummary.decisions",
  "workSummary.verification",
  "workSummary.nextSteps",
  "verification.summary",
  "verification.gaps",
] as const;
export type PrivateSelectionField = (typeof PRIVATE_SELECTION_FIELDS)[number];

/**
 * The field a selected block names: one name per field. A request for one field may leave the name out (`fallback`).
 * Undefined for a name that is no field.
 */
export function privateSelectionFieldOf(
  field: string | undefined,
  fallback?: PrivateSelectionField,
): PrivateSelectionField | undefined {
  if (field === undefined) return fallback;
  return (PRIVATE_SELECTION_FIELDS as readonly string[]).includes(field) ? (field as PrivateSelectionField) : undefined;
}

/** A list field's items as they are stored, from the text of its editor: one per line, trimmed, empty lines dropped. */
export function listItemsOfText(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** The text of a list field: its items joined by a line break. A selected block's offsets count in it. */
export function listTextOf(items: readonly string[]): string {
  return items.join("\n");
}

/**
 * Each block of a list's text (`listTextOf(items)`) cut back to the items it covers. With o_j = Σ_{t<j}(len_t + 1),
 * Fragment(i, j) = [max(s_i, o_j), min(e_i, o_j + len_j)) − o_j, kept where not empty. An item may hold line breaks, so
 * items are told by their lengths. `blocks` are in order and apart: two pointers, O(items + blocks). Returns, per item,
 * its fragments as `[start, end, i]`.
 */
export function cutToItems(
  items: readonly string[],
  blocks: ReadonlyArray<readonly [number, number]>,
): Array<Array<[number, number, number]>> {
  let from = 0;
  let first = 0;
  return items.map((item) => {
    const to = from + item.length;
    const fragments: Array<[number, number, number]> = [];
    while (first < blocks.length && blocks[first]![1] <= from) first += 1;
    for (let at = first; at < blocks.length && blocks[at]![0] < to; at += 1) {
      const start = Math.max(blocks[at]![0], from);
      const end = Math.min(blocks[at]![1], to);
      if (start < end) fragments.push([start - from, end - from, at]);
    }
    from = to + 1;
    return fragments;
  });
}

/**
 * A stretch `[start, end)` of an editor's text, as offsets in the text of the list the editor makes
 * (`listTextOf(listItemsOfText(text))`). An edge in characters the list drops (the space around a line, an empty line)
 * moves inward to the nearest character kept. Undefined when the stretch holds no character the list keeps.
 */
export function listTextRange(text: string, start: number, end: number): { start: number; end: number } | undefined {
  let offset = 0;
  let listed = 0;
  let from: number | undefined;
  let to: number | undefined;
  for (const line of text.split("\n")) {
    const kept = line.trim();
    if (kept.length > 0) {
      const keptStart = offset + line.indexOf(kept);
      const keptEnd = keptStart + kept.length;
      if (listed > 0) listed += 1;
      const lo = Math.max(start, keptStart);
      const hi = Math.min(end, keptEnd);
      if (lo < hi) {
        from ??= listed + (lo - keptStart);
        to = listed + (hi - keptStart);
      }
      listed += kept.length;
    }
    offset += line.length + 1;
  }
  return from === undefined || to === undefined ? undefined : { start: from, end: to };
}

const TAG = /<(\/?)private>/gi;

/**
 * Whether `[start, end)` of `text` is one whole private block: it begins with an opening tag, ends with the closing
 * tag that pairs with it as brackets pair, and no tag lies across either edge. Tags are units, in any letter case.
 */
export function isPrivateBlock(text: string, start: number, end: number): boolean {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length || start >= end)
    return false;
  let depth = 0;
  TAG.lastIndex = start;
  for (let match = TAG.exec(text); match; match = TAG.exec(text)) {
    const tagEnd = match.index + match[0].length;
    if (depth === 0 && (match.index !== start || match[1] === "/")) return false;
    if (tagEnd > end) return false;
    depth += match[1] === "/" ? -1 : 1;
    if (depth === 0) return tagEnd === end;
  }
  return false;
}

/**
 * How the private tags of `text` pair, as brackets: the outermost blocks in order, where the last closing tag that pairs
 * with nothing ends, and where the first opening tag left open begins.
 */
function readPrivateTags(text: string) {
  const blocks: Array<{ start: number; end: number }> = [];
  const opens: number[] = [];
  let strayEnd = 0;
  TAG.lastIndex = 0;
  for (let match = TAG.exec(text); match; match = TAG.exec(text)) {
    if (match[1] !== "/") {
      opens.push(match.index);
      continue;
    }
    const end = match.index + match[0].length;
    const start = opens.pop();
    // A block is pushed only when no tag is open, so every later open lies past its end: a pair never encloses an
    // earlier block, and the blocks stay the outermost ones, in order.
    if (start === undefined) strayEnd = end;
    else if (opens.length === 0) blocks.push({ start, end });
  }
  return { blocks, strayEnd, openStart: opens[0] ?? text.length };
}

/**
 * Every whole private block of `text`, outermost only and in order: what an editor offers to hide. Tags pair as
 * brackets; a tag that pairs with nothing is no block. Each range passes `isPrivateBlock`.
 */
export function privateBlocksOf(text: string): Array<{ start: number; end: number }> {
  return readPrivateTags(text).blocks;
}

/**
 * The stretches of `text` that its private tags may have been meant to cover, apart and in order: its blocks, and for a
 * tag that pairs with nothing the text up to it (a closing one) or from it on (an opening one). Every tag of `text`, and
 * so every range `isPrivateBlock` takes, lies in one of them.
 */
export function privateStretchesOf(text: string): Array<{ start: number; end: number }> {
  const { blocks, strayEnd, openStart } = readPrivateTags(text);
  return [
    ...(strayEnd > 0 ? [{ start: 0, end: strayEnd }] : []),
    ...blocks.filter(({ start }) => start >= strayEnd),
    ...(openStart < text.length ? [{ start: openStart, end: text.length }] : []),
  ];
}

/**
 * The words a list item's row takes when the list is rewritten item for item: `after` at the row's place, when the row
 * holds exactly the item that stood there before; undefined otherwise. `before` must be in the same form as the row's
 * words.
 */
export function projectListRow(
  before: readonly string[],
  after: readonly string[],
  row: { position: number; text: string },
): string | undefined {
  if (before.length !== after.length) throw new RangeError("A rewritten list keeps its length.");
  const { position, text } = row;
  return Number.isInteger(position) && position >= 0 && position < before.length && text === before[position]
    ? after[position]
    : undefined;
}
