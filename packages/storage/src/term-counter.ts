import { bitCount, createTrie, foldUnit, unitsOf, UPPER_A, UPPER_Z } from "./pattern-trie.js";

const CODE_UNITS = 65_536;

interface Automaton {
  /** The column of each UTF-16 unit, a capital's being its small letter's; column 0 is a unit in no term. */
  columns: Uint16Array;
  /** The state after `state` reads a unit: `next[state * width + columns[unit]]`. */
  next: Int32Array;
  /** The bits of the terms a state's text ends with. */
  ends: Int32Array;
  width: number;
}

function columnsOf(units: Iterable<number>): { columns: Uint16Array; width: number } {
  const columns = new Uint16Array(CODE_UNITS);
  let width = 1;
  for (const unit of units) if (columns[unit] === 0) columns[unit] = width++;
  return { columns, width };
}

/**
 * Aho-Corasick: a state goes on as its longest proper suffix in the trie does, but for its own children, and ends the
 * terms that suffix ends. Breadth first: a suffix is shorter, so it is complete before a state copies from it.
 */
function automatonOf(terms: readonly string[]): Automaton {
  const { firstChild, nextSibling, unit, ends } = createTrie(terms.map(unitsOf));
  const { columns, width } = columnsOf(terms.flatMap(unitsOf));
  const next = new Int32Array(ends.length * width);
  const suffix = new Int32Array(ends.length);
  const queue = [0];
  for (const state of queue) {
    ends[state]! |= ends[suffix[state]!]!;
    next.copyWithin(state * width, suffix[state]! * width, (suffix[state]! + 1) * width);
    for (let child = firstChild[state]!; child !== 0; child = nextSibling[child]!) {
      const edge = state * width + columns[unit[child]!]!;
      suffix[child] = next[edge]!;
      next[edge] = child;
      queue.push(child);
    }
  }
  // Only now: a text's capital reads as its small letter, but a term's capital is a unit no folded text holds.
  for (let capital = UPPER_A; capital <= UPPER_Z; capital += 1) columns[capital] = columns[foldUnit(capital)]!;
  return { columns, next, ends, width };
}

/**
 * For distinct `terms`, counts those a text contains: |{t : fold(text).includes(t)}|, where `fold` makes only ASCII
 * capitals small. One table step per UTF-16 unit, whatever the number of terms.
 */
export function createTermCounter(terms: readonly string[]): (text: string) => number {
  const { columns, next, ends, width } = automatonOf(terms);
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
