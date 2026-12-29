export const UPPER_A = 65;
export const UPPER_Z = 90;
const TO_LOWER = 32;
/** One bit of a 32-bit integer per word. */
const MAX_WORDS = 31;

/** The trie of some words, state 0 its root. As lists of children, it takes room for the words' units and no more. */
export interface Trie {
  /** The first child of a state, and the next one of the same parent; 0 is none. */
  firstChild: Int32Array;
  nextSibling: Int32Array;
  /** The UTF-16 unit that leads to a state. */
  unit: Uint16Array;
  /** The bit of the word that ends at a state. */
  ends: Int32Array;
  /** The bits of every word that passes through a state or ends there. */
  through: Int32Array;
}

export function unitsOf(text: string): number[] {
  return Array.from({ length: text.length }, (_, at) => text.charCodeAt(at));
}

/** Only ASCII capitals fold, as in SQLite `lower()`. */
export function foldUnit(unit: number): number {
  return unit >= UPPER_A && unit <= UPPER_Z ? unit + TO_LOWER : unit;
}

export function bitCount(mask: number): number {
  let count = 0;
  for (let rest = mask; rest !== 0; rest &= rest - 1) count += 1;
  return count;
}

/** The state after `state` reads `unit`, or 0 when no word goes on that way. */
export function childOf({ firstChild, nextSibling, unit: units }: Trie, state: number, unit: number): number {
  let child = firstChild[state]!;
  while (child !== 0 && units[child] !== unit) child = nextSibling[child]!;
  return child;
}

/** Word n has bit n. */
export function createTrie(words: readonly (readonly number[])[]): Trie {
  if (words.length > MAX_WORDS) throw new RangeError(`At most ${MAX_WORDS} words can be found.`);
  const states = 1 + words.reduce((total, word) => total + word.length, 0);
  const trie: Trie = {
    firstChild: new Int32Array(states),
    nextSibling: new Int32Array(states),
    unit: new Uint16Array(states),
    ends: new Int32Array(states),
    through: new Int32Array(states),
  };
  let last = 0;
  const addChild = (state: number, unit: number): number => {
    last += 1;
    trie.unit[last] = unit;
    trie.nextSibling[last] = trie.firstChild[state]!;
    trie.firstChild[state] = last;
    return last;
  };
  words.forEach((word, index) => {
    let state = 0;
    for (const unit of word) {
      state = childOf(trie, state, unit) || addChild(state, unit);
      trie.through[state]! |= 1 << index;
    }
    trie.ends[state]! |= 1 << index;
  });
  return trie;
}
