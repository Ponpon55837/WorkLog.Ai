const UPPER_A = 65;
const UPPER_Z = 90;
const TO_LOWER = 32;
const CODE_UNITS = 65_536;
/** One bit of a 32-bit integer per word. */
const MAX_WORDS = 31;

/** The trie of some words. A walk starts at state 0 and reads `unit` by `next[state * width + columns[unit]]`. */
export interface Trie {
  /** The column of each UTF-16 unit, a capital's being its small letter's; column 0 stands for a unit in no word. */
  columns: Uint16Array;
  /** The state after a step, or 0 when no word goes on that way. */
  next: Int32Array;
  /** The bit of the word that ends at a state. */
  ends: Int32Array;
  /** The bits of every word that passes through a state or ends there. */
  through: Int32Array;
  width: number;
}

export function unitsOf(text: string): number[] {
  return Array.from({ length: text.length }, (_, at) => text.charCodeAt(at));
}

export function bitCount(mask: number): number {
  let count = 0;
  for (let rest = mask; rest !== 0; rest &= rest - 1) count += 1;
  return count;
}

/** Only ASCII capitals fold, as in SQLite `lower()`: a word with a capital is never found. Word n has bit n. */
export function createTrie(words: readonly (readonly number[])[]): Trie {
  if (words.length > MAX_WORDS) throw new RangeError(`At most ${MAX_WORDS} words can be found.`);
  const columns = new Uint16Array(CODE_UNITS);
  let width = 1;
  for (const word of words) for (const unit of word) if (columns[unit] === 0) columns[unit] = width++;
  const states = 1 + words.reduce((total, word) => total + word.length, 0);
  const next = new Int32Array(states * width);
  const ends = new Int32Array(states);
  const through = new Int32Array(states);
  let last = 0;
  words.forEach((word, index) => {
    let state = 0;
    for (const unit of word) {
      const edge = state * width + columns[unit]!;
      if (next[edge] === 0) next[edge] = ++last;
      state = next[edge]!;
      through[state]! |= 1 << index;
    }
    ends[state]! |= 1 << index;
  });
  for (let unit = UPPER_A; unit <= UPPER_Z; unit += 1) columns[unit] = columns[unit + TO_LOWER]!;
  return { columns, next, ends, through, width };
}
