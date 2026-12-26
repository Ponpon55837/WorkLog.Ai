import { bitCount, createTrie, unitsOf, type Trie } from "./pattern-trie.js";

/**
 * Aho-Corasick: gives each missing transition that of the state's longest proper suffix in the trie, and each state the
 * words its suffixes end. Breadth first: a suffix is shorter, so it is complete before a state copies from it.
 */
function followSuffixes({ next, ends, width }: Trie): void {
  const suffix = new Int32Array(ends.length);
  const queue = [0];
  for (const state of queue) {
    ends[state]! |= ends[suffix[state]!]!;
    for (let column = 1; column < width; column += 1) {
      const edge = state * width + column;
      const shorter = state === 0 ? 0 : next[suffix[state]! * width + column]!;
      const child = next[edge]!;
      if (child === 0) next[edge] = shorter;
      else {
        suffix[child] = shorter;
        queue.push(child);
      }
    }
  }
}

/**
 * For distinct `terms`, counts those a text contains: |{t : fold(text).includes(t)}|, where `fold` makes only ASCII
 * capitals small. One table step per UTF-16 unit, whatever the number of terms.
 */
export function createTermCounter(terms: readonly string[]): (text: string) => number {
  const trie = createTrie(terms.map(unitsOf));
  followSuffixes(trie);
  const { columns, next, ends, width } = trie;
  const all = 2 ** terms.length - 1;
  return (text) => {
    let state = 0;
    let seen = ends[0]!;
    for (let at = 0; at < text.length && seen !== all; at += 1) {
      state = next[state * width + columns[text.charCodeAt(at)]!]!;
      seen |= ends[state]!;
    }
    return bitCount(seen);
  };
}
