// The contract, written without the product: Sessions are totally ordered by (at, id), and "after the record a" is that
// order. Also the seeded worlds, full of equal instants, and the shrinker both runners share.

/** @typedef {{ at: number, id: number, mark: boolean }} Entry `at` is one of a few instants; ids are distinct. */

const placesOf = new WeakMap();
/** Remembers each entry's place in the order of writing, for the order `written`. */
export function placed(entries) {
  entries.forEach((entry, place) => placesOf.set(entry, place));
  return entries;
}

/** Lexicographic, as SQL's `(s.at, s.id) > (a.at, a.id)`. */
export const after = (s, a) => s.at > a.at || (s.at === a.at && s.id > a.id);
const tied = (s, a) => s.at === a.at && s.id !== a.id;

/** The product also sorts by (completed_at, walk_seq): a fix may break ties by either, but one site by one of them. */
export const ORDERS = {
  id: after,
  written: (s, a) => s.at > a.at || (s.at === a.at && placesOf.get(s) > placesOf.get(a)),
};

/** Wrong predicates, and the properties of `brokenLaws` each must break: no two break the same set. */
export const MUTANTS = {
  "time only, >": { after: (s, a) => s.at > a.at, breaks: ["covers", "splits"] },
  "time only, >=": { after: (s, a) => s.at >= a.at, breaks: ["splits", "strict", "one-way"] },
  "id compared the other way": {
    after: (s, a) => s.at > a.at || (s.at === a.at && s.id < a.id),
    breaks: ["splits"],
  },
  // On a tie the id only tells the start itself apart, so two tied records are each after the other.
  "id ignored on a tie": { after: (s, a) => s.at > a.at || tied(s, a), breaks: ["splits", "one-way"] },
  "both columns compared at once": {
    after: (s, a) => s.at >= a.at && s.id > a.id,
    breaks: ["covers", "splits"],
  },
};

/** The laws of a strict total order that has ORDER BY at, id as its list. O(n^2) per world. */
export function brokenLaws(entries, predicate) {
  const broken = new Set();
  const list = [...entries].sort((a, b) => a.at - b.at || a.id - b.id);
  list.forEach((a, place) => {
    list.forEach((s, at) => {
      const [forth, back] = [predicate(s, a), predicate(a, s)];
      if (s === a && forth) broken.add("strict");
      if (s !== a && !forth && !back) broken.add("covers");
      if (forth && back) broken.add("one-way");
      if (forth !== at > place) broken.add("splits");
    });
  });
  return broken;
}

/** mulberry32: a 32-bit seed gives the whole run. */
export function randomOf(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Entries in the order they are written, which neither their instants nor their ids follow. The first mark is a start. */
export function generate(random, { most = 6 } = {}) {
  const below = (count) => Math.floor(random() * count);
  const instants = 3 + below(3);
  const size = 2 + below(most - 1);
  const ids = Array.from({ length: size }, (_, id) => id);
  for (let at = size - 1; at > 0; at -= 1) {
    const other = below(at + 1);
    [ids[at], ids[other]] = [ids[other], ids[at]];
  }
  const start = below(size);
  return placed(ids.map((id, index) => ({ at: below(instants), id, mark: index === start || below(4) === 0 })));
}

/** Drops entries, then marks, then lowers an instant, while `fails` holds: no such step can make the result smaller. */
export function shrink(entries, fails) {
  let kept = entries;
  for (let moved = true; moved;) {
    moved = false;
    const smaller = kept.flatMap((entry, index) => {
      const put = (change) => kept.map((other, at) => (at === index ? { ...entry, ...change } : other));
      return [
        kept.filter((_, at) => at !== index),
        ...(entry.mark ? [put({ mark: false })] : []),
        ...(entry.at > 0
          ? [
              kept.map((other) => (other.at === entry.at ? { ...other, at: entry.at - 1 } : other)),
              put({ at: entry.at - 1 }),
            ]
          : []),
      ];
    });
    const next = smaller.find((candidate) => candidate.some((entry) => entry.mark) && fails(placed(candidate)));
    if (next) {
      kept = next;
      moved = true;
    }
  }
  return kept;
}

export const show = (entries) =>
  entries.map(({ at, id, mark }) => `{at:${at}, id:${id}${mark ? ", mark" : ""}}`).join("  then  ");
