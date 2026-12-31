import { referencesIn, referencesWithin } from "./outstanding-item-relevance.js";

export const REWORD_SIMILARITY_THRESHOLD = 0.5;

/** The schema allows at most 20 x 20 pairs; above this a malformed caller gets no quadratic fuzzy pairing. */
const MAX_REWORD_PAIR_COUNT = 2_500;

export interface RewordPreviousItem {
  id: string;
  position: number;
  text: string;
}

export interface RewordNextEntry {
  index: number;
  text: string;
}

export interface RewordPair {
  id: string;
  index: number;
  similarity: number;
}

type BigramCounts = { counts: Map<string, number>; total: number };

function normalizeForSimilarity(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function bigramCounts(text: string): BigramCounts {
  const characters = [...normalizeForSimilarity(text)];
  const counts = new Map<string, number>();
  if (characters.length === 0) return { counts, total: 0 };
  if (characters.length === 1) return { counts: new Map([[characters[0]!, 1]]), total: 1 };
  for (let index = 0; index < characters.length - 1; index++) {
    const bigram = characters[index]! + characters[index + 1]!;
    counts.set(bigram, (counts.get(bigram) ?? 0) + 1);
  }
  return { counts, total: characters.length - 1 };
}

function diceFromCounts(left: BigramCounts, right: BigramCounts): number {
  if (left.total === 0 || right.total === 0) return 0;
  const [small, large] = left.counts.size <= right.counts.size ? [left, right] : [right, left];
  let shared = 0;
  for (const [bigram, count] of small.counts) {
    const other = large.counts.get(bigram);
    if (other) shared += Math.min(count, other);
  }
  return (2 * shared) / (left.total + right.total);
}

/** Character bigrams, because CJK text has no word breaks. */
export function outstandingTextSimilarity(a: string, b: string): number {
  return diceFromCounts(bigramCounts(a), bigramCounts(b));
}

/**
 * One-to-one pairs of the stored rows and the new texts they were reworded into, greedy on the best similarity. A row
 * a can become text b only if R(a) = ∅ or R(b) ⊆ R(a), R being `referencesIn`: else the id would move to other work.
 */
export function pairRewordedItems(
  previous: readonly RewordPreviousItem[],
  next: readonly RewordNextEntry[],
  threshold = REWORD_SIMILARITY_THRESHOLD,
): RewordPair[] {
  if (previous.length === 0 || next.length === 0) return [];
  if (previous.length * next.length > MAX_REWORD_PAIR_COUNT) return [];
  const previousCounts = previous.map((item) => bigramCounts(item.text));
  const nextCounts = next.map((entry) => bigramCounts(entry.text));
  const previousReferences = previous.map((item) => referencesIn(item.text));
  const nextReferences = next.map((entry) => referencesIn(entry.text));
  const candidates: Array<RewordPair & { distance: number }> = [];
  previous.forEach((item, previousIndex) => {
    next.forEach((entry, nextIndex) => {
      const named = previousReferences[previousIndex]!;
      if (named.numbers.length > 0 && !referencesWithin(nextReferences[nextIndex]!, named)) return;
      const similarity = diceFromCounts(previousCounts[previousIndex]!, nextCounts[nextIndex]!);
      if (similarity >= threshold) {
        candidates.push({
          id: item.id,
          index: entry.index,
          similarity,
          distance: Math.abs(item.position - entry.index),
        });
      }
    });
  });
  candidates.sort(
    (left, right) =>
      right.similarity - left.similarity ||
      left.distance - right.distance ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0) ||
      left.index - right.index,
  );
  const usedIds = new Set<string>();
  const usedIndexes = new Set<number>();
  const pairs: RewordPair[] = [];
  for (const { id, index, similarity } of candidates) {
    if (usedIds.has(id) || usedIndexes.has(index)) continue;
    usedIds.add(id);
    usedIndexes.add(index);
    pairs.push({ id, index, similarity });
  }
  return pairs;
}

/**
 * A rank of rows for `pairSameWords`, by tiers: the first of `behind` that holds for one row and not the other puts
 * that row after it. Rows no tier tells apart stay in the order of `position`, then `id`.
 */
export const rankBy =
  <Row>(...behind: ReadonlyArray<(row: Row) => boolean>) =>
  (left: Row, right: Row): number => {
    for (const tier of behind) {
      const order = Number(tier(left)) - Number(tier(right));
      if (order !== 0) return order;
    }
    return 0;
  };

/**
 * Which stored row each text of a list is, by the words alone: the identity of an item of a list that is written whole.
 * Rows and texts of the same words are paired in order, the k-th text of the words with the k-th of its rows by
 * `position` (then `id`), so what a write does to the words of an item (hiding a block of it) never changes which row
 * it is. Only where the list holds fewer of the words than the rows do, `keep` ranks the rows (best first) and the rows
 * paired are the best of them, still in the order of `position`. Sorting the rows of each words: O(n log n).
 * Returns, for each text, its row or undefined, and no row twice.
 */
export function pairSameWords<Row extends { id: string; position: number; text: string }>(
  texts: readonly string[],
  rows: readonly Row[],
  keep: (left: Row, right: Row) => number = () => 0,
): Array<Row | undefined> {
  const byPosition = (left: Row, right: Row) => left.position - right.position || (left.id < right.id ? -1 : 1);
  const rowsOf = new Map<string, Row[]>();
  for (const row of rows) {
    const same = rowsOf.get(row.text);
    if (same) same.push(row);
    else rowsOf.set(row.text, [row]);
  }
  const indexesOf = new Map<string, number[]>();
  texts.forEach((text, index) => {
    const same = indexesOf.get(text);
    if (same) same.push(index);
    else indexesOf.set(text, [index]);
  });
  const paired: Array<Row | undefined> = texts.map(() => undefined);
  for (const [text, indexes] of indexesOf) {
    const candidates = rowsOf.get(text);
    if (!candidates) continue;
    const chosen = [...candidates].sort((left, right) => keep(left, right) || byPosition(left, right));
    chosen.length = Math.min(chosen.length, indexes.length);
    chosen.sort(byPosition);
    chosen.forEach((row, k) => (paired[indexes[k]!] = row));
  }
  return paired;
}

/** Re-serialisation, not rewording: Unicode NFC, trimmed, white space collapsed, one trailing full stop dropped. */
export function normalizeDecisionText(text: string): string {
  return text
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.。]$/u, "");
}
