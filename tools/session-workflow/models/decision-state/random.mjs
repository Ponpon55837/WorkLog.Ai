/** The same draws for the same seed (mulberry32). */
export function drawsOf(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (count) => Math.floor(next() * count);
  return {
    chance: (share) => next() < share,
    upTo,
    one: (list) => list[upTo(list.length)],
    some: (list, share) => list.filter(() => next() < share),
  };
}
