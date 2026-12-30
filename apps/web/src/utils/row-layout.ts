export type RowKey = string | number;

/** Row `i` spans `offsets[i]` to `offsets[i + 1]`, so there is one more offset than there are keys. */
export interface RowLayout {
  keys: readonly RowKey[];
  offsets: readonly number[];
}

/** Without `keyOf`, a row is known by its content; the nth copy of the same content gets its own key. */
export function rowKeys<T>(items: readonly T[], keyOf?: (item: T) => RowKey): RowKey[] {
  if (keyOf) return items.map(keyOf);
  const copies = new Map<string, number>();
  return items.map((item) => {
    const content = JSON.stringify(item);
    const copy = copies.get(content) ?? 0;
    copies.set(content, copy + 1);
    return `${copy}:${content}`;
  });
}

export function rowLayout(
  keys: readonly RowKey[],
  heights: ReadonlyMap<RowKey, number>,
  estimatedHeight: number,
): RowLayout {
  const offsets = [0];
  let offset = 0;
  for (const key of keys) {
    offset += heights.get(key) ?? estimatedHeight;
    offsets.push(offset);
  }
  return { keys, offsets };
}

/** The last row that starts at or above `offset`: max { i : offsets[i] ≤ offset }, by binary search. */
export function rowAt({ keys, offsets }: RowLayout, offset: number): number {
  let low = 0;
  let high = Math.max(0, keys.length - 1);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (offsets[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** The row in both layouts that is nearest to row `from` of the first, those below it before those above it. */
function sharedRow(before: RowLayout, after: RowLayout, from: number): { before: number; after: number } | undefined {
  if (before.keys === after.keys) return { before: from, after: from };
  const indexAfter = new Map(after.keys.map((key, index) => [key, index]));
  const nearestFirst = [...before.keys.keys()].slice(from).concat([...before.keys.keys()].slice(0, from).reverse());
  const index = nearestFirst.find((candidate) => indexAfter.has(before.keys[candidate]!));
  return index === undefined ? undefined : { before: index, after: indexAfter.get(before.keys[index]!)! };
}

/**
 * The scroll position that leaves the first row in view where it is on the screen: top' = offset'(i) + (top − offset(i)).
 * When that row is gone, i is the nearest row still there; layouts that share no row are different lists: top' = 0.
 * A list at its top was not scrolled and stays there, so that a new first row shows.
 */
export function heldScrollTop(before: RowLayout, after: RowLayout, top: number): number {
  if (before.keys.length === 0 || top <= 0) return 0;
  const row = sharedRow(before, after, rowAt(before, top));
  return row ? Math.max(0, after.offsets[row.after]! + top - before.offsets[row.before]!) : 0;
}

/**
 * How far the rows may stay ahead of an element at `top` that must not be written to: `wanted`, as far as neither spacer
 * goes below 0 and the rows stay between both ends. With s and e the rows drawn first and after the last at `top`:
 * shift = clamp(wanted, max(−top, offset(e) − total), min(offset(s), total − height − top)), so it is 0 at both ends.
 */
export function spacerShift(
  layout: RowLayout,
  { top, height, overscan }: { top: number; height: number; overscan: number },
  wanted: number,
): number {
  const { offsets } = layout;
  const total = offsets.at(-1)!;
  const first = Math.max(0, rowAt(layout, top) - overscan);
  const end = Math.min(offsets.length - 1, rowAt(layout, top + height) + overscan + 1);
  const most = Math.min(offsets[first]!, total - height - top);
  const least = Math.max(-top, offsets[end]! - total);
  return Math.max(least, Math.min(most, wanted));
}
